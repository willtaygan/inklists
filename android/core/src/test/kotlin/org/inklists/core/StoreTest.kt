package org.inklists.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test

/** Orders of events a real server cannot easily be made to produce. */
class StoreTest {
    private val ann = Person("p_ann", "Ann")
    private val bob = Person("p_bob", "Bob")
    private val requests = mutableListOf<SyncRequest>()
    private var now = Moment(1_000_000, 1_000, 7)
    private var answer: suspend (SyncRequest) -> SyncReply = { reply() }
    private val store = Store(MemoryStorage(), { now }) { _, r -> requests += r; answer(r) }
    private fun reply(epoch: String = "e1", cursor: Long = 10, reset: Boolean = false, items: List<ItemRow> = emptyList()) =
        SyncReply(true, epoch, cursor, reset, listOf(ListRow("list-0001", "Groceries")), items, ann)
    private fun add(text: String) = Change("item", newId(), mapOf("text" to JsonPrimitive(text)), create = true, list = "list-0001")
    private fun go(work: suspend () -> Unit) = runBlocking { store.enter("https://x.example", "t", ann); work() }

    @Test fun `an edit made while sending is neither lost nor dropped by the reply`() = go {
        store.edit(listOf(add("one")))
        val sending = CompletableDeferred<Unit>(); val finish = CompletableDeferred<Unit>()
        answer = { sending.complete(Unit); finish.await(); reply() }
        runBlocking {
            val sync = launch { store.sync() }
            sending.await()
            store.edit(listOf(add("two"))) // must not wait for the network
            finish.complete(Unit); sync.join()
        }
        assertEquals(1, store.view.value.waiting)
        assertEquals(listOf("two"), store.view.value.items.values.map { it.text })
    }

    @Test fun `signed out by the server keeps unsent edits, only for the same person`() = go {
        store.edit(listOf(add("one")))
        answer = { throw Refused(401, "signed_out", "") }
        assertThrows(Refused::class.java) { runBlocking { store.sync() } }
        assertFalse(store.view.value.meta.signedIn); assertEquals(1, store.view.value.waiting)
        store.enter("https://moved.example", "t2", ann)
        assertEquals(1, store.view.value.waiting)
        store.enter("https://moved.example", "t3", bob)
        assertEquals(0, store.view.value.waiting)
    }

    @Test fun `other refusals change nothing`() = go {
        store.edit(listOf(add("one")))
        for (e in listOf(Refused(401, "not_inklists", ""), Refused(0, "no_answer", ""), Refused(503, "unavailable", ""))) {
            answer = { throw e }
            assertThrows(Refused::class.java) { runBlocking { store.sync() } }
            assertTrue(store.view.value.meta.signedIn); assertEquals(1, store.view.value.waiting)
        }
    }

    @Test fun `after a restore, every batch forgets what it was based on`() = go {
        answer = { reply(cursor = 500) }; store.sync()
        store.edit(List(250) { add("n$it") })
        requests.clear(); answer = { reply(epoch = "e2", cursor = 120, reset = true) }; store.sync()
        assertEquals(listOf(200, 50), requests.map { it.ops.size })
        assertEquals("e1", requests[0].epoch)
        assertEquals("e2", requests[1].epoch); assertTrue(requests[1].ops.all { it.base == 0L })
    }

    @Test fun `and so do edits kept through a sign-out`() = go {
        answer = { reply(cursor = 500) }; store.sync()
        store.edit(listOf(add("one")))
        answer = { throw Refused(401, "signed_out", "") }; runCatching { store.sync() }
        store.enter("https://x.example", "t", ann); requests.clear(); answer = { reply() }; store.sync()
        assertEquals(0L, requests[0].ops.single().base)
    }

    @Test fun `a corrected clock does not age an edit`() = go {
        now = Moment(0, 5_000, 7); store.edit(listOf(add("one")))
        now = Moment(1_800_000_000_000, 65_000, 7); store.sync()
        assertEquals(60_000L, requests[0].now - requests[0].ops.single().madeAt)
    }

    @Test fun `after a restart the phone's clock is all there is`() = go {
        store.edit(listOf(add("one")))
        now = Moment(1_060_000, 10, 8); store.sync()
        assertEquals(60_000L, requests[0].now - requests[0].ops.single().madeAt)
    }

    @Test fun `new labels survive a failure half way`() = go {
        store.sync()
        store.edit(List(250) { add("n$it") })
        var n = 0
        answer = { if (n++ == 0) reply(items = listOf(ItemRow("x", "list-0001", "Eggs", changedBy = "p_bob"))) else throw Refused(0, "no_answer", "") }
        val seen = mutableSetOf<String>()
        runCatching { store.sync(seen) }
        assertEquals(setOf("x"), seen); assertEquals(50, store.view.value.waiting)
    }

    @Test fun `undo leaves an added item alone once someone else has changed it`() = go {
        val c = add("Milk"); val undo = store.edit(listOf(c)).undo
        answer = { reply(items = listOf(ItemRow(c.target, "list-0001", "Oat milk", changedBy = "p_bob"))) }; store.sync()
        assertFalse(store.undo(undo)); assertFalse(store.view.value.items.getValue(c.target).deleted)
    }

    @Test fun `undo of an add waits for news, and gives way to a change this phone had not seen`() = go {
        val c = add("Milk"); val undo = store.edit(listOf(c)).undo
        answer = { reply(items = listOf(ItemRow(c.target, "list-0001", "Milk", changedBy = "p_ann"))) }; store.sync()
        assertTrue(store.undo(undo)); store.edit(listOf(add("after"))); requests.clear()
        answer = { reply(items = if (requests.size == 1) listOf(ItemRow(c.target, "list-0001", "Oat milk", changedBy = "p_bob")) else emptyList()) }
        val heard = Heard(); store.sync(heard = heard)
        assertTrue(heard.undoLeftOut); assertEquals(0, store.view.value.waiting); assertFalse(store.view.value.items.getValue(c.target).deleted)
        assertEquals(listOf(0, 1), requests.map { it.ops.size }) // the undo itself was never sent
    }

    @Test fun `undo of an add nobody touched is sent`() = go {
        val c = add("Milk"); val undo = store.edit(listOf(c)).undo; store.undo(undo)
        answer = { reply(items = listOf(ItemRow(c.target, "list-0001", "Milk", changedBy = "p_ann"))) }
        store.sync(); assertEquals(listOf(1, 1), requests.map { it.ops.size }); assertEquals(undo.single().undoes, requests[1].ops.single().undoes)
    }

    @Test fun `what the server could not keep is told until it is read, also after a restart`() = runBlocking {
        val disk = MemoryStorage(); var status = "applied"
        fun open() = Store(disk) { _, r -> reply(items = emptyList()).copy(results = r.ops.map { Result(it.id, status) }) }
        val s = open(); s.enter("https://x.example", "t", ann)
        val list = Change("list", "list-0001", mapOf("name" to JsonPrimitive("Groceries")), create = true)
        val milk = add("Milk"); val eggs = add("Eggs"); val tea = add("Tea"); s.edit(listOf(list, milk, eggs, tea))
        fun set(c: Change, k: String, v: JsonPrimitive) = Change("item", c.target, mapOf(k to v))
        s.edit(listOf(set(eggs, "done", JsonPrimitive(true)))); s.edit(listOf(set(tea, "deleted", JsonPrimitive(true))))
        status = "gone"; s.sync()
        val want = listOf("Groceries", "Milk (Groceries)", "Eggs (Groceries), completed") // removing the tea that is gone lost nothing
        assertEquals(want, s.view.value.lost); assertEquals(0, s.view.value.waiting); assertEquals(3, s.view.value.unsaved)
        val again = open(); again.load(); assertEquals(want, again.view.value.lost)
        val read = again.view.value.refused; status = "rejected"; again.edit(listOf(add("Later"))); again.sync() // refused after the person pressed OK
        again.forget(read); assertEquals(listOf("Later (Groceries)"), again.view.value.lost)
        again.leave(0); assertEquals("not agreed to", listOf("Later (Groceries)"), again.view.value.lost)
        assertEquals(0, again.enter("https://x.example", "t", ann)); assertEquals(1, again.view.value.lost.size)
        assertEquals(1, again.enter("https://x.example", "t", bob)); assertEquals(emptyList<String>(), again.view.value.lost)
    }

    @Test fun `a removal the server rejects is told, one of something gone is not`() = go {
        val milk = add("Milk"); val eggs = add("Eggs"); store.edit(listOf(milk, eggs)); store.sync()
        store.edit(listOf(milk, eggs).map { Change("item", it.target, mapOf("deleted" to JsonPrimitive(true))) })
        answer = { r -> reply().copy(results = r.ops.zip(listOf("gone", "rejected")) { o, s -> Result(o.id, s) }) }; store.sync()
        assertEquals(listOf("An item, removed"), store.view.value.lost.map { it.replace("Eggs (Groceries)", "An item") })
    }

    @Test fun `a server that does not know private lists takes none away`() = go {
        store.sync(); store.sync(); assertEquals(setOf("list-0001"), store.view.value.lists.keys)
    }

    @Test fun `the names kept with an edit are not sent`() = go {
        store.edit(listOf(add("Milk"))); store.sync(); assertFalse(json.encodeToString(SyncRequest.serializer(), requests.last()).contains("about"))
    }

    @Test fun `a person removed and added again keeps their unsent edits, and others are told what went`() = go {
        store.edit(listOf(add("one")))
        assertEquals(0, store.enter("https://x.example", "t2", Person("p_new", "ann"))); assertEquals(1, store.view.value.waiting)
        assertEquals(1, store.enter("https://other.example", "t3", Person("p_other", "Ann"))); assertEquals(0, store.view.value.waiting)
    }

    @Test fun `a reply for a copy that was read afresh meanwhile is not used`() = runBlocking {
        val disk = MemoryStorage(); lateinit var s: Store; var n = 0; val asked = mutableListOf<Long>()
        s = Store(disk) { _, r ->
            asked += r.cursor
            if (++n == 2) { disk.commit(true, emptyList(), emptyList(), emptyList(), Meta("", 0, ann, "https://x.example", "t"), false); s.load() } // mended: starts from 0
            reply(cursor = 50 + n.toLong(), items = if (r.cursor == 0L) listOf(ItemRow("all", "l", "Eggs")) else emptyList())
        }
        s.enter("https://x.example", "t", ann); s.sync(); s.sync()
        assertEquals(listOf(0L, 51L, 0L), asked); assertEquals(setOf("all"), s.view.value.items.keys)
    }

    @Test fun `an endless reply is cut off`() {
        val endless = object : java.io.InputStream() { override fun read() = 1; override fun read(b: ByteArray, o: Int, l: Int) = l }
        assertNull(readAtMost(endless, 100_000)); assertEquals(3, readAtMost("abc".byteInputStream(), 3)!!.size); assertNull(readAtMost("abcd".byteInputStream(), 3))
    }

    @Test fun `undo takes back an added item, and a rename has no undo`() = go {
        val c = add("Milk"); val undo = store.edit(listOf(c)).undo
        assertTrue(store.edit(listOf(Change("item", c.target, mapOf("text" to JsonPrimitive("Tea"))))).undo.isEmpty())
        assertTrue(store.undo(undo)); assertTrue(store.view.value.items.getValue(c.target).deleted)
    }

    @Test fun `a double tap does not spoil undo`() = go {
        val c = add("Milk"); store.edit(listOf(c))
        val remove = listOf(Change("item", c.target, mapOf("deleted" to JsonPrimitive(true))))
        val first = store.edit(remove); val second = store.edit(remove)
        assertTrue(second.ops.isEmpty()); assertEquals(2, store.view.value.waiting)
        assertTrue(store.undo(first.undo)); assertFalse(store.view.value.items.getValue(c.target).deleted)
    }

    @Test fun `an undo that changes nothing says so`() = go {
        val c = add("Milk"); store.edit(listOf(c)); fun done(on: Boolean) = Change("item", c.target, mapOf("done" to JsonPrimitive(on)))
        val undo = store.edit(listOf(done(true))).undo; store.edit(listOf(done(false)))
        assertFalse(store.undo(undo)); assertEquals(3, store.view.value.waiting)
    }

    @Test fun `text that is the same once tidied is not an edit`() = go {
        val c = add("Milk"); store.edit(listOf(c))
        assertTrue(store.edit(listOf(Change("item", c.target, mapOf("text" to JsonPrimitive(" Milk  "))))).ops.isEmpty()); assertEquals(1, store.view.value.waiting)
    }

    @Test fun `signing out keeps edits made after the person agreed to lose the others`() = go {
        store.edit(listOf(add("one"))); store.edit(listOf(add("late")))
        store.leave(1); assertEquals(2, store.view.value.waiting); assertFalse(store.view.value.meta.signedIn)
        store.leave(2); assertEquals(0, store.view.value.waiting); assertNull(store.view.value.meta.me)
        assertEquals("https://x.example", store.view.value.meta.server)
    }

    @Test fun `text the server would refuse is never saved`() = go {
        for (t in listOf(" \u00A0", "x".repeat(501))) assertThrows(IllegalArgumentException::class.java) { runBlocking { store.edit(listOf(add(t))) } }
        assertEquals(0, store.view.value.waiting)
        store.edit(listOf(add("🧈".repeat(500)))); assertEquals(1, store.view.value.waiting)
    }
}

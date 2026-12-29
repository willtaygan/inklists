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
        SyncReply(true, epoch, cursor, reset, emptyList(), items, ann)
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
        store.edit(List(250) { add("n$it") })
        var n = 0
        answer = { if (n++ == 0) reply(items = listOf(ItemRow("x", "l", "Eggs", changedBy = "p_bob"))) else throw Refused(0, "no_answer", "") }
        val seen = mutableSetOf<String>()
        runCatching { store.sync(seen) }
        assertEquals(setOf("x"), seen); assertEquals(50, store.view.value.waiting)
    }

    @Test fun `undo leaves an added item alone once someone else has changed it`() = go {
        val c = add("Milk"); val undo = store.edit(listOf(c)).undo
        answer = { reply(items = listOf(ItemRow(c.target, "list-0001", "Oat milk", changedBy = "p_bob"))) }; store.sync()
        assertFalse(store.undo(undo)); assertFalse(store.view.value.items.getValue(c.target).deleted)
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

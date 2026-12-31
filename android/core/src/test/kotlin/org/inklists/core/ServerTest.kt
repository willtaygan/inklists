package org.inklists.core

import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.InetSocketAddress
import kotlin.random.Random
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** Against the real server code. Run with `node android/test.mjs`, which starts a private one and signs three people in. */
class ServerTest {
    private val url = checkNotNull(System.getenv("INKLISTS_TEST_URL")) { "Run this with: node android/test.mjs" }
    private val names = listOf("A", "B", "C")
    private val tokens = names.associateWith { System.getenv("INKLISTS_TEST_TOKEN_$it")!! }
    private val api = Api("Test phone")

    private inner class Phone(name: String, clock: () -> Long = System::currentTimeMillis) {
        var drop = false
        val store = Store(MemoryStorage(), { Moment(clock()) }) { m, r -> api.sync(m.server, m.token!!, r).also { if (drop) { drop = false; throw Refused(0, "lost", "signal lost") } } }
        init { runBlocking { store.enter(url, tokens.getValue(name), Person("?", name)) } }
        val items get() = store.view.value.items
    }
    private fun item(target: String, vararg set: Pair<String, Any>, create: Boolean = false, list: String? = null, onlyIfDone: Boolean = false) =
        Change("item", target, set.associate { (k, v) -> k to if (v is Boolean) JsonPrimitive(v) else JsonPrimitive(v.toString()) }, create, list, onlyIfDone)
    private fun newList(id: String, name: String) = Change("list", id, mapOf("name" to JsonPrimitive(name)), create = true)

    /** New lists are private. */
    private suspend fun share(who: String, list: String, with: JsonElement = JsonPrimitive("everyone")) = api.share(url, tokens.getValue(who), list, with)
    private suspend fun id(name: String) = api.sync(url, tokens.getValue(name), SyncRequest("", 0, 0, emptyList())).me!!.id
    private suspend fun only(vararg people: String) = JsonArray(people.map { JsonPrimitive(id(it)) })

    @Test fun `a list is private until it is shared, also one just made here`() = runBlocking {
        val a = Phone("A"); val b = Phone("B"); val c = Phone("C"); val l = newId(); b.store.sync(); c.store.sync()
        a.store.edit(listOf(newList(l, "Presents"), item(newId(), "text" to "Scarf", create = true, list = l)))
        assertEquals("before it is sent", "me", a.store.view.value.lists.getValue(l).shared)
        a.store.sync(); b.store.sync(); assertEquals("me", a.store.view.value.lists.getValue(l).shared); assertFalse(l in b.store.view.value.lists)
        val asks = api.sharing(url, tokens.getValue("A"), l); assertTrue(asks.canChange); assertEquals("me", asks.shared); assertEquals(listOf("A"), asks.people.filter { it.sees }.map { it.name })
        assertEquals(404, (runCatching { api.sharing(url, tokens.getValue("B"), l) }.exceptionOrNull() as Refused).status)
        share("A", l, only("B")); for (p in listOf(a, b, c)) p.store.sync()
        assertEquals("chosen", a.store.view.value.lists.getValue(l).shared); assertEquals(listOf("Scarf"), b.items.values.filter { it.list == l }.map { it.text }); assertFalse(l in c.store.view.value.lists)
        val hears = api.sharing(url, tokens.getValue("B"), l); assertFalse(hears.canChange); assertEquals("A", hears.maker); assertEquals(listOf("A", "B"), hears.people.map { it.name })
        assertEquals("not_your_list", (runCatching { share("B", l) }.exceptionOrNull() as Refused).error)
        // B may add people only once A allows it.
        val b1 = tokens.getValue("B"); val cat = listOf(id("C")); assertEquals(null, hears.canAdd)
        assertEquals("not_your_list", (runCatching { api.addPeople(url, b1, l, cat) }.exceptionOrNull() as Refused).error)
        api.share(url, tokens.getValue("A"), l, null, true); val may = api.sharing(url, b1, l); assertTrue(may.canAdd!!.any { it.name == "C" }); assertFalse(may.canAdd!!.any { it.name == "B" }); assertEquals(listOf("A", "B"), may.people.map { it.name })
        api.addPeople(url, b1, l, cat); c.store.sync(); assertTrue(l in c.store.view.value.lists); assertTrue(api.sharing(url, tokens.getValue("A"), l).othersAdd)
    }

    @Test fun `the phone hears who may invite people`() = runBlocking {
        // A is an admin, B was allowed to by A, C was not: see android/test.mjs.
        for ((name, may) in mapOf("A" to true, "B" to true, "C" to false)) { val p = Phone(name); assertFalse(p.store.view.value.meta.me!!.invites); p.store.sync(); assertEquals(name, may, p.store.view.value.meta.me!!.invites) }
    }

    @Test fun `someone new is invited with a link that works`() = runBlocking {
        val made = api.invite(url, tokens.getValue("B"), "Nia"); assertEquals("Nia", made.name)
        assertEquals("Nia", api.checkInvite(inviteLink(made.invite.link, allowLocalHttp = true)))
        val again = api.invite(url, tokens.getValue("B"), "nia"); assertEquals("as first written", "Nia", again.name)
        assertEquals("the lost link stops", 410, (runCatching { api.checkInvite(made.invite) }.exceptionOrNull() as Refused).status)
        assertEquals("name_taken", (runCatching { api.invite(url, tokens.getValue("A"), "Nia") }.exceptionOrNull() as Refused).error)
        assertEquals("admin_only", (runCatching { api.invite(url, tokens.getValue("C"), "Oz") }.exceptionOrNull() as Refused).error)
    }

    @Test fun `access taken away while offline costs no other edit, and the lost ones are told`() = runBlocking {
        val a = Phone("A"); val b = Phone("B"); val l = newId(); val own = newId(); val milk = newId(); val nails = newId()
        a.store.edit(listOf(newList(l, "Groceries"), item(milk, "text" to "Milk", create = true, list = l))); a.store.sync(); share("A", l, only("B"))
        b.store.edit(listOf(newList(own, "Shed"))); b.store.sync(); assertTrue(milk in b.items)
        // B is offline: the edits to the lost list come first, and there are more than one request holds.
        b.store.edit(listOf(item(milk, "done" to true)) + List(230) { item(newId(), "text" to "g$it", create = true, list = l) } + item(nails, "text" to "Nails", create = true, list = own))
        share("A", l, JsonPrimitive("me"))
        val heard = Heard(); b.store.sync(heard = heard)
        val v = b.store.view.value
        assertEquals(0, v.waiting); assertEquals(listOf("Groceries"), heard.unshared.map { it.name }); assertFalse(l in v.lists); assertTrue("nothing of it is left on the phone", v.items.values.none { it.list == l })
        assertEquals(231, v.lost.size); assertTrue("Milk (Groceries), completed" in v.lost); assertTrue("g229 (Groceries)" in v.lost); assertTrue(v.lost.none { "Nails" in it })
        assertEquals("Nails", Phone("B").also { it.store.sync() }.items.getValue(nails).text)
        a.store.sync(); assertFalse(a.items.getValue(milk).done); assertEquals(1, a.items.values.count { it.list == l })
    }

    @Test fun `given, taken and given again, everything is back and nothing is called new`() = runBlocking {
        val a = Phone("A"); val b = Phone("B"); val c = Phone("C"); val l = newId(); val milk = newId(); val eggs = newId(); val seen = mutableSetOf<String>()
        a.store.edit(listOf(newList(l, "Groceries"), item(milk, "text" to "Milk", create = true, list = l), item(eggs, "text" to "Eggs", create = true, list = l))); a.store.sync(); b.store.sync()
        suspend fun hear(p: Phone, n: Int) { seen.clear(); p.store.sync(seen); assertEquals(n, p.items.values.count { it.list == l }) }
        share("A", l, only("B")); hear(b, 2); assertTrue("a whole new list", seen.isEmpty())
        share("A", l, only("B", "C")); hear(b, 2); assertTrue("sent again for C, but the same", seen.isEmpty()); hear(c, 2)
        a.store.edit(listOf(item(milk, "text" to "Oat milk"))); a.store.sync(); hear(b, 2); assertEquals(setOf(milk), seen)
        share("A", l, JsonPrimitive("me")); hear(b, 0)
        a.store.edit(listOf(item(eggs, "done" to true))); a.store.sync(); hear(b, 0)
        share("A", l); hear(b, 2); assertTrue(b.items.getValue(eggs).done); assertEquals("Oat milk", b.items.getValue(milk).text); assertEquals("everyone", b.store.view.value.lists.getValue(l).shared)
        b.store.edit(listOf(item(milk, "done" to true))); b.store.sync(); a.store.sync(); assertTrue(a.items.getValue(milk).done)
    }

    @Test fun `starting the copy over keeps unsent edits`() = runBlocking {
        val a = Phone("A"); val l = newId(); val jam = newId(); a.store.edit(listOf(newList(l, "Groceries"))); a.store.sync()
        // Every request asks from the start, so every reply says: forget what you have, here is all of it.
        var resets = 0
        val p = Store(MemoryStorage()) { m, r -> api.sync(m.server, m.token!!, r.copy(cursor = 0)).also { if (it.reset) resets++ } }
        p.enter(url, tokens.getValue("A"), Person("?", "A")); p.sync()
        p.edit(List(210) { item(newId(), "text" to "n$it", create = true, list = l) } + item(jam, "text" to "Jam", create = true, list = l))
        p.sync(); assertEquals(3, resets); assertEquals("Jam", p.view.value.items.getValue(jam).text)
        assertEquals(0, p.view.value.waiting); assertEquals(emptyList<String>(), p.view.value.lost)
        a.store.sync(); assertEquals(211, a.items.values.count { it.list == l })
    }

    @Test fun `every case in merge-cases json`() = runBlocking {
        val cases = Json.parseToJsonElement(File(System.getenv("INKLISTS_TEST_CASES")).readText()).jsonObject.getValue("cases").jsonArray.map { it.jsonObject }
        val failed = mutableListOf<String>()
        for (c in cases) {
            val name = c.getValue("name").jsonPrimitive.content
            val wrong = names.associateWithTo(mutableMapOf()) { 0L }
            val phones = names.associateWith { n -> Phone(n) { System.currentTimeMillis() + wrong.getValue(n) } }
            val l = newId(); val x = newId()
            phones.getValue("A").store.edit(listOf(newList(l, "Groceries"), item(x, "text" to "Milk", create = true, list = l)))
            phones.getValue("A").store.sync(); share("A", l)
            for (p in phones.values) p.store.sync()
            val undo = mutableMapOf<String, List<Change>>()
            for (s in c.getValue("steps").jsonArray.map { it.jsonObject }) {
                delay(40)
                fun has(k: String) = s[k]?.jsonPrimitive
                has("clock")?.let { wrong[it.content] = s.getValue("seconds").jsonPrimitive.long * 1000 }
                has("sync")?.let {
                    val p = phones.getValue(it.content); val lose = has("lose_reply")?.boolean == true
                    p.drop = lose
                    try { p.store.sync(); check(!lose) } catch (e: Refused) { if (!lose) throw e }
                }
                val who = has("phone")?.content ?: continue
                val st = phones.getValue(who).store
                when {
                    "do" in s -> undo[who] = st.edit(listOf(Change("item", x, s.getValue("do").jsonObject))).undo
                    "clear" in s -> undo[who] = st.edit(listOf(item(x, "deleted" to true, onlyIfDone = true))).undo
                    "undo" in s -> st.undo(undo.getValue(who))
                    else -> error("unknown step $s")
                }
            }
            repeat(2) { for (p in phones.values) p.store.sync() }
            for ((n, p) in phones) {
                val got = p.items.getValue(x)
                val want = c.getValue("expect") as? JsonObject
                val ok = if (want == null) got.deleted else !got.deleted && want.all { (k, v) -> json.encodeToJsonElement(ItemRow.serializer(), got).jsonObject[k] ?: JsonPrimitive(false) == v }
                if (!ok) failed += "$name (phone $n): $got"
            }
        }
        println("merge cases: ${cases.size} run on ${names.size} phones, ${failed.size} wrong")
        assertTrue(cases.size >= 16)
        assertEquals(emptyList<String>(), failed)
    }

    @Test fun `random edits, offline spells and lost replies all end the same`() = runBlocking {
        val seed = System.getenv("SEED")?.toLong() ?: System.nanoTime()
        println("random seed $seed")
        val rnd = Random(seed)
        repeat(4) { game ->
            val phones = names.map { n -> val off = (rnd.nextInt(3) - 1) * 3_600_000L; Phone(n) { System.currentTimeMillis() + off } }
            val l = newId()
            phones[0].store.edit(listOf(newList(l, "Game $game")))
            phones[0].store.sync(); share("A", l)
            for (p in phones) p.store.sync()
            var added = 0
            repeat(70) { step ->
                val p = phones.random(rnd)
                val mine = p.items.values.filter { it.list == l }
                val it = mine.randomOrNull(rnd)
                val kind = rnd.nextInt(10)
                when {
                    kind < 2 || it == null -> { added++; p.store.edit(listOf(item(newId(), "text" to "item $step", create = true, list = l))) }
                    kind < 4 -> p.store.edit(listOf(item(it.id, "done" to !it.done)))
                    kind < 5 -> p.store.edit(listOf(item(it.id, "text" to "renamed $step")))
                    kind < 6 -> p.store.edit(listOf(item(it.id, "deleted" to !it.deleted)))
                    kind < 7 -> p.store.edit(mine.filter { i -> i.done && !i.deleted }.map { i -> item(i.id, "deleted" to true, onlyIfDone = true) })
                    else -> { p.drop = rnd.nextInt(4) == 0; runCatching { p.store.sync() }; p.drop = false }
                }
            }
            repeat(2) { for (p in phones) p.store.sync() }
            fun show(p: Phone) = p.items.values.filter { it.list == l }.sortedBy { it.id }
            val fresh = Phone("C").also { it.store.sync() }
            for (p in phones) { assertEquals(show(phones[0]), show(p)); assertEquals(0, p.store.view.value.waiting) }
            assertEquals("nothing lost, nothing doubled", added, show(phones[0]).size)
            assertEquals("a new phone sees the same", show(phones[0]), show(fresh))
        }
    }

    @Test fun `more than 200 waiting edits all arrive, tidied as the server would`() = runBlocking {
        val a = Phone("A"); val l = newId(); val odd = newId()
        a.store.edit(listOf(newList(l, "Long")) + List(450) { item(newId(), "text" to "n$it", create = true, list = l) } + item(odd, "text" to " Cake\u00A0\n\ud83c ", create = true, list = l))
        val before = a.items.getValue(odd).text
        a.store.sync()
        assertEquals(0, a.store.view.value.waiting)
        assertEquals(451, a.items.values.count { it.list == l })
        assertEquals(before, a.items.getValue(odd).text)
    }

    @Test fun `sign in, wrong password, invite, sign out`() = runBlocking {
        val wrong = runCatching { api.login(url, "A", "nope") }.exceptionOrNull() as Refused
        assertEquals("wrong_login", wrong.error); assertFalse(wrong.signedOut)
        val invite = inviteLink(url + "/#invite=" + System.getenv("INKLISTS_TEST_INVITE"), allowLocalHttp = true)
        assertEquals("Dee", api.checkInvite(invite))
        assertEquals("Dee", api.acceptInvite(invite, "Dee-password").person.name)
        assertEquals("invite_expired", (runCatching { api.acceptInvite(invite, "Dee-password") }.exceptionOrNull() as Refused).error)
        val dee = api.login(url, "dee", "Dee-password")
        val ask = SyncRequest("", 0, 0, emptyList())
        assertEquals("Dee", api.sync(url, dee.token, ask).me?.name)
        api.logout(url, dee.token)
        assertTrue((runCatching { api.sync(url, dee.token, ask) }.exceptionOrNull() as Refused).signedOut)
    }

    @Test fun `a reply with something else where words should be is not InkLists`() = runBlocking {
        var body = ""
        val fake = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        fake.createContext("/api") { x -> x.requestBody.readBytes(); val b = body.toByteArray(); x.sendResponseHeaders(200, b.size.toLong()); x.responseBody.use { it.write(b) } }
        fake.start()
        try {
            val at = "http://127.0.0.1:${fake.address.port}"
            for (odd in listOf("null", "5", "{}", "[]")) {
                body = """{"ok":true,"name":$odd,"token":$odd,"person":{"id":"p","name":"A"}}"""
                for (e in listOf(runCatching { api.checkInvite(Invite(at, "x")) }, runCatching { api.login(at, "A", "x") }).map { it.exceptionOrNull() })
                    assertEquals(odd, "not_inklists", (e as? Refused ?: throw AssertionError("$odd: $e")).error)
            }
        } finally { fake.stop(0) }
    }

    @Test fun `a wifi sign-in page or a redirect is not InkLists`() = runBlocking {
        var status = 200; var followed = false
        val fake = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        fake.createContext("/elsewhere") { followed = true; it.sendResponseHeaders(200, -1); it.close() }
        fake.createContext("/api") { x ->
            x.requestBody.readBytes(); x.responseHeaders.add("Location", "/elsewhere")
            val b = "<html>Welcome to our wifi</html>".toByteArray(); x.sendResponseHeaders(status, b.size.toLong()); x.responseBody.use { it.write(b) }
        }
        fake.start()
        try {
            for (s in listOf(200, 302, 307, 401, 511)) {
                status = s
                val e = runCatching { api.sync("http://127.0.0.1:${fake.address.port}", "secret", SyncRequest("", 0, 0, emptyList())) }.exceptionOrNull() as Refused
                assertEquals("not_inklists", e.error); assertFalse(e.signedOut)
            }
            assertFalse(followed)
        } finally { fake.stop(0) }
        assertEquals(0, (runCatching { api.logout("http://127.0.0.1:${fake.address.port}", "x") }.exceptionOrNull() as Refused).status)
    }
}

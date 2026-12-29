package org.inklists.app

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonPrimitive
import org.inklists.core.*
import org.junit.*
import org.junit.Assert.*
import org.junit.runner.RunWith

/** The phone's real database and key store. */
@RunWith(AndroidJUnit4::class)
class StorageTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val name = "test.db"
    private fun edit(n: Int, base: Long = 5) = Kept(Op("op-$n", "item", "item-$n", mapOf("text" to JsonPrimitive("n$n 🧈"), "done" to JsonPrimitive(true)), 100L + n, base), 7, 3)
    @Before @After fun clean() { context.deleteDatabase(name) }

    @Test fun keepsEverythingAcrossAReopen() = runBlocking {
        val meta = Meta("e", 9, Person("p", "Ann"), "https://x.example", "locked")
        SqliteStorage(context, name).apply {
            add(listOf(edit(1), edit(2), edit(3)))
            commit(false, listOf(ListRow("l", "Groceries")), listOf(ItemRow("i", "l", "Eggs", done = true, doneAt = 4)), listOf(1), meta, false)
            close()
        }
        val s = SqliteStorage(context, name)
        val r = s.read()
        assertEquals(meta, r.meta); assertEquals("Groceries", r.lists.single().name); assertEquals(4L, r.items.single().doneAt)
        assertEquals(listOf(edit(2), edit(3)), r.waiting.map { it.kept }); assertEquals(listOf(2L, 3L), r.waiting.map { it.key })
        s.commit(true, emptyList(), emptyList(), listOf(3), meta, true)
        assertTrue(s.read().items.isEmpty()); assertEquals(listOf(edit(2, base = 0)), s.read().waiting.map { it.kept })
        assertEquals("a sent key is never used again", 4L, s.add(listOf(edit(4))).single().key)
        s.wipe(Meta(), keepWaiting = true); assertEquals(2, s.read().waiting.size); assertTrue(s.read().waiting.all { it.op.base == 0L })
        s.wipe(Meta(), keepWaiting = false); assertEquals(0, s.read().waiting.size)
        s.close()
    }

    @Test fun waitsForTheDisk() = runBlocking {
        val s = SqliteStorage(context, name)
        fun setting(which: String) = runBlocking { s.tx { rawQuery("PRAGMA $which", null).use { it.moveToFirst(); it.getString(0) } } }
        assertNotEquals("wal", setting("journal_mode")); assertEquals("FULL", "2", setting("synchronous"))
        s.close()
    }

    private fun damage(from: Long) = java.io.RandomAccessFile(context.getDatabasePath(name), "rw").use { f -> f.seek(from); while (f.filePointer < f.length()) f.write(0x5A) }
    private val meta = Meta("e", 9, Person("p", "Ann"), "https://x.example", "locked")

    @Test fun savesUnsentEditsFromADamagedFile() = runBlocking {
        SqliteStorage(context, name).apply { add(listOf(edit(0), edit(1), edit(2))); commit(false, emptyList(), List(800) { ItemRow("i$it", "l", "Eggs ".repeat(20)) }, listOf(1), meta, false); close() }
        damage(from = 15 * 4096L)
        val s = SqliteStorage(context, name); val r = s.read()
        assertEquals("starts again from nothing, still signed in", meta.copy(epoch = "", cursor = 0), r.meta); assertTrue(r.items.isEmpty())
        assertEquals(listOf(edit(1, base = 0), edit(2, base = 0)), r.waiting.map { it.kept }); assertFalse(s.lost)
        assertEquals("keep their numbers", listOf(2L, 3L), r.waiting.map { it.key })
        s.add(listOf(edit(3))); assertEquals(3, s.read().waiting.size); s.close()
        assertFalse(java.io.File("${context.getDatabasePath(name)}-damaged").exists())
    }

    @Test fun saysSoWhenADamagedFileCannotBeRead() = runBlocking {
        SqliteStorage(context, name).apply { add(listOf(edit(1))); commit(false, emptyList(), emptyList(), emptyList(), meta, false); close() }
        damage(from = 0)
        val s = SqliteStorage(context, name); assertNull(s.read().meta.me); assertTrue(s.lost)
        s.add(listOf(edit(2))); assertEquals(1, s.read().waiting.size); s.close()
    }

    @Test fun keepsRefusedEditsUntilTheyAreRead() = runBlocking {
        fun refused(n: Int) = edit(n).copy(about = About("n$n", "Groceries"))
        val s = SqliteStorage(context, name).apply { add(listOf(edit(1), edit(2))); commit(false, emptyList(), List(800) { ItemRow("i$it", "l", "Eggs ".repeat(20)) }, listOf(1, 2), meta, true, listOf(refused(1), refused(2))); close() }
        assertEquals(listOf(refused(1), refused(2)), s.read().refused); s.wipe(meta, keepWaiting = true); s.forget(listOf("op-1")); assertEquals(listOf(refused(2)), s.read().refused)
        s.tx { execSQL("INSERT INTO waiting (row) VALUES ('{half')") }; assertEquals("saved from a damaged file", listOf(refused(2)), s.read().refused)
        s.wipe(meta, keepWaiting = false); assertTrue(s.read().refused.isEmpty()); s.close()
    }

    @Test fun takesAwayOnlyTheListsNoLongerShared() = runBlocking {
        val s = SqliteStorage(context, name); fun row(n: String, l: String) = ItemRow(n, l, "Eggs")
        s.add(listOf(edit(1))); s.commit(false, listOf(ListRow("a", "A"), ListRow("b", "B")), listOf(row("1", "a"), row("2", "b"), row("3", "a")), emptyList(), meta, false)
        s.commit(false, listOf(ListRow("c", "C", shared = "chosen")), listOf(row("4", "c")), emptyList(), meta, false, dropLists = listOf("a"), dropItems = listOf("1", "3"))
        s.close(); val r = SqliteStorage(context, name).run { read().also { close() } }
        assertEquals(setOf("b", "c"), r.lists.map { it.id }.toSet()); assertEquals(setOf("2", "4"), r.items.map { it.id }.toSet()); assertEquals(1, r.waiting.size); assertEquals("chosen", r.lists.single { it.id == "c" }.shared)
    }

    @Test fun opensTheFileOfVersion03() = runBlocking {
        SqliteStorage(context, name).apply { add(listOf(edit(1))); commit(false, emptyList(), emptyList(), emptyList(), meta, false); tx { execSQL("DROP TABLE refused"); version = 1 }; close() }
        val s = SqliteStorage(context, name); assertEquals(1, s.read().waiting.size); assertEquals(meta, s.read().meta); assertFalse(s.lost); s.close()
        // … and mends one.
        SqliteStorage(context, name).apply { tx { execSQL("DROP TABLE refused"); version = 1; execSQL("INSERT INTO items (id, row) VALUES ('x', '{half')") }; close() }
        val m = SqliteStorage(context, name); assertEquals(1, m.read().waiting.size); assertFalse(m.lost); m.close()
    }

    @Test fun savesTheEditsAroundOneThatCannotBeRead() = runBlocking {
        val s = SqliteStorage(context, name).apply { add(listOf(edit(1), edit(2), edit(3))); commit(false, emptyList(), emptyList(), emptyList(), meta, false) }
        s.tx { execSQL("UPDATE waiting SET row = '{half' WHERE id = 2") }
        assertEquals(listOf(edit(1, base = 0), edit(3, base = 0)), s.read().waiting.map { it.kept })
        assertTrue("and says one is gone", s.lost); assertEquals("Ann", s.read().meta.me?.name); s.close()
    }

    /** Whose they are is lost, so they must be shown and never sent under the next sign-in. */
    @Test fun showsTheEditsOfASignInThatCannotBeRead() = runBlocking {
        val s = SqliteStorage(context, name).apply { add(listOf(edit(1), edit(2))); commit(false, emptyList(), emptyList(), listOf(2), meta, false, listOf(edit(3).copy(status = "gone"))) }
        s.add(listOf(edit(4))); s.tx { execSQL("UPDATE meta SET row = '{half'") }
        val r = s.read(); assertNull(r.meta.me); assertTrue("none may be sent", r.waiting.isEmpty()); assertTrue(s.lost)
        assertEquals(listOf("op-3", "op-1", "op-4"), r.refused.map { it.op.id }); assertEquals("n1 🧈, completed", View(r.meta, emptyMap(), emptyMap(), 0, r.refused).lost[1]); s.close()
    }

    @Test fun signsInAndOutOnADamagedFile() = runBlocking {
        for (keep in listOf(true, false)) {
            clean()
            val s = SqliteStorage(context, name).apply { add(listOf(edit(1))); commit(false, emptyList(), List(800) { ItemRow("i$it", "l", "Eggs ".repeat(20)) }, emptyList(), meta, false); close() }
            damage(from = 15 * 4096L)
            s.wipe(meta.copy(token = "new"), keep)
            assertEquals("new", s.read().meta.token); assertEquals(if (keep) 1 else 0, s.read().waiting.size); assertTrue(s.read().items.isEmpty()); s.close()
        }
    }

    @Test fun writesNothingToADamagedFileUntilMended() = runBlocking {
        val s = SqliteStorage(context, name).apply { commit(false, emptyList(), List(800) { ItemRow("i$it", "l", "Eggs ".repeat(20)) }, emptyList(), meta, false); close() }
        damage(from = 15 * 4096L)
        assertThrows(android.database.sqlite.SQLiteDatabaseCorruptException::class.java) { runBlocking { s.commit(true, emptyList(), emptyList(), emptyList(), meta.copy(cursor = 10), false) } }
        assertTrue(s.damaged); assertThrows(android.database.sqlite.SQLiteDatabaseCorruptException::class.java) { runBlocking { s.add(listOf(edit(1))) } }
        // Mending cannot finish (nowhere to put the damaged file): still nothing is written, and it can be tried again.
        val inTheWay = java.io.File("${context.getDatabasePath(name)}-damaged").apply { mkdir(); java.io.File(this, "x").writeText("x") }
        assertThrows(Exception::class.java) { runBlocking { s.read() } }; assertThrows(android.database.sqlite.SQLiteDatabaseCorruptException::class.java) { runBlocking { s.add(listOf(edit(1))) } }
        inTheWay.deleteRecursively()
        assertEquals(0L, s.read().meta.cursor); assertFalse(s.damaged); assertTrue(s.mended); assertEquals(1, s.add(listOf(edit(1))).size); s.close()
    }

    @Test fun locksTheToken() {
        val safe = Safe("test"); val a = safe.lock("secret")
        assertFalse(a.contains("secret")); assertNotEquals(a, safe.lock("secret")); assertEquals("secret", Safe("test").open(a))
        assertThrows(java.security.GeneralSecurityException::class.java) { Safe("other").open(a) }
    }

    @Test fun tidiesTheSameOnThePhone() {
        assertEquals("a b", tidy(" a\u00A0\u180E\u2003\u2028\u3000\t\u0085b")); assertEquals("Cake \uFFFD", tidy("Cake \ud83c"))
    }
}

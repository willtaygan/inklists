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
        SqliteStorage(context, name).apply { read(); close() }
        val db = context.openOrCreateDatabase(name, 0, null)
        db.rawQuery("PRAGMA journal_mode", null).use { it.moveToFirst(); assertNotEquals("wal", it.getString(0)) }
        db.close()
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

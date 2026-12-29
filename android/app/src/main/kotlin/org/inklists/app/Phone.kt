package org.inklists.app

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteDatabaseCorruptException
import android.database.sqlite.SQLiteOpenHelper
import android.os.SystemClock
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import org.inklists.core.*

/** The phone's own database. Each method is one transaction: it happens completely or not at all. */
class SqliteStorage(context: Context, name: String = "inklists.db") : Storage {
    private val file: File = context.getDatabasePath(name)
    private val aside = File("$file-damaged")
    /** The file turned out to be damaged. Nothing more is written until [read] has mended it. */
    @Volatile var damaged = false; private set
    /** It was mended. The app clears this once it has asked the server for the lists again. */
    @Volatile var mended = false
    /** Mending could not save every unsent edit. The app clears this once it has told the person. */
    @Volatile var lost = false

    // Android's own answer to a damaged file is to delete it, and the unsent edits with it. This one only takes note.
    private val helper = object : SQLiteOpenHelper(context, name, null, 2, { damaged = true }) {
        // Whatever this phone's default is, wait until a save is really on the disk: the battery may die.
        init { setWriteAheadLoggingEnabled(false) }
        override fun onConfigure(db: SQLiteDatabase) { db.execSQL("PRAGMA synchronous = FULL") }
        override fun onCreate(db: SQLiteDatabase) {
            db.execSQL("CREATE TABLE lists (id TEXT PRIMARY KEY, row TEXT NOT NULL)")
            db.execSQL("CREATE TABLE items (id TEXT PRIMARY KEY, row TEXT NOT NULL)")
            db.execSQL("CREATE TABLE waiting (id INTEGER PRIMARY KEY AUTOINCREMENT, row TEXT NOT NULL)")
            db.execSQL("CREATE TABLE meta (id INTEGER PRIMARY KEY CHECK (id = 1), row TEXT NOT NULL)")
            onUpgrade(db, 1, 2)
        }
        override fun onUpgrade(db: SQLiteDatabase, from: Int, to: Int) = db.execSQL("CREATE TABLE refused (id INTEGER PRIMARY KEY, row TEXT NOT NULL)")
    }

    internal suspend fun <T> tx(mending: Boolean = false, work: SQLiteDatabase.() -> T): T = withContext(Dispatchers.IO) {
        if (damaged && !mending) throw SQLiteDatabaseCorruptException("not mended yet")
        val db = helper.writableDatabase
        db.beginTransaction()
        try { db.work().also { db.setTransactionSuccessful() } } finally { db.endTransaction() }
    }
    private fun <T> SQLiteDatabase.all(table: String, kind: KSerializer<T>): List<Pair<Long, T>> =
        rawQuery("SELECT rowid, row FROM $table ORDER BY rowid", null).use { c -> buildList { while (c.moveToNext()) add(c.getLong(0) to json.decodeFromString(kind, c.getString(1))) } }
    private fun <T> SQLiteDatabase.put(table: String, id: Any?, kind: KSerializer<T>, row: T): Long =
        insertWithOnConflict(table, null, ContentValues().apply {
            when (id) { is String -> put("id", id); is Long -> put("id", id) }
            put("row", json.encodeToString(kind, row))
        }, SQLiteDatabase.CONFLICT_REPLACE).also { check(it != -1L) }
    private fun SQLiteDatabase.meta(meta: Meta) = put("meta", 1L, Meta.serializer(), meta)
    private fun SQLiteDatabase.forgetBases() { for ((key, e) in all("waiting", Kept.serializer())) put("waiting", key, Kept.serializer(), e.noBase()) }

    override suspend fun read(): Saved {
        if (!damaged && !aside.exists()) try { return readAll() } catch (e: SQLiteDatabaseCorruptException) { damaged = true } catch (e: IllegalArgumentException) { damaged = true }
        mend()
        return readAll()
    }

    /**
     * Start a new file with what can still be read of the sign-in and the unsent edits; the lists come back from the server.
     * The damaged file goes last, so this can stop anywhere and be done again;
     * until it is done nothing else is written.
     */
    private suspend fun mend() {
        withContext(Dispatchers.IO) {
            damaged = true
            helper.close()
            if (!aside.exists()) { File("$file-journal").renameTo(File("$aside-journal")); check(file.renameTo(aside)) } else SQLiteDatabase.deleteDatabase(file)
        }
        var meta = Meta(); val edits = mutableListOf<Pair<Long, Kept>>(); val refused = mutableListOf<Pair<Long, Kept>>(); var whole = false; var skipped = false
        withContext(Dispatchers.IO) {
            try {
                SQLiteDatabase.openDatabase(aside.path, null, SQLiteDatabase.OPEN_READWRITE, {}).use { db ->
                    // On its own: without a sign-in the edits can still be read.
                    try { db.all("meta", Meta.serializer()).firstOrNull()?.let { meta = it.second } } catch (_: android.database.SQLException) {} catch (_: IllegalArgumentException) {}
                    fun save(table: String, to: MutableList<Pair<Long, Kept>>) = db.rawQuery("SELECT id, row FROM $table ORDER BY rowid", null).use { c -> while (c.moveToNext()) try { to += c.getLong(0) to json.decodeFromString(Kept.serializer(), c.getString(1)) } catch (_: IllegalArgumentException) { skipped = true } }
                    save("waiting", edits)
                    if (db.version >= 2) save("refused", refused)
                    whole = !skipped && (meta.me != null || edits.isEmpty())
                }
            } catch (_: android.database.SQLException) {} catch (_: IllegalArgumentException) {}
        }
        tx(mending = true) {
            for ((id, e) in refused) put("refused", id, Kept.serializer(), e)
            // Nobody knows any more whose they are, so they must not go out under the next sign-in: show them instead.
            if (meta.me == null) for ((_, e) in edits) put("refused", null, Kept.serializer(), e.copy(status = "rejected"))
            else for ((id, e) in edits) put("waiting", id, Kept.serializer(), e.noBase()) // the same numbers: a sync under way goes by them
            meta(meta.copy(epoch = "", cursor = 0))
        }
        if (!whole) lost = true
        withContext(Dispatchers.IO) { SQLiteDatabase.deleteDatabase(aside); check(!aside.exists()) }
        mended = true
        damaged = false
    }

    private suspend fun readAll() = tx {
        Saved(all("meta", Meta.serializer()).firstOrNull()?.second ?: Meta(), all("lists", ListRow.serializer()).map { it.second },
            all("items", ItemRow.serializer()).map { it.second }, all("waiting", Kept.serializer()).map { Waiting(it.first, it.second) }, all("refused", Kept.serializer()).map { it.second })
    }
    override suspend fun add(edits: List<Kept>) = tx { edits.map { Waiting(put("waiting", null, Kept.serializer(), it), it) } }
    override suspend fun commit(reset: Boolean, lists: List<ListRow>, items: List<ItemRow>, sent: List<Long>, meta: Meta, forgetBases: Boolean, refused: List<Kept>, dropLists: List<String>, dropItems: List<String>): Unit = tx {
        if (reset) { delete("lists", null, null); delete("items", null, null) }
        for (id in dropLists) delete("lists", "id = ?", arrayOf(id))
        for (id in dropItems) delete("items", "id = ?", arrayOf(id))
        for (l in lists) put("lists", l.id, ListRow.serializer(), l)
        for (i in items) put("items", i.id, ItemRow.serializer(), i)
        for (k in sent) delete("waiting", "id = $k", null)
        if (forgetBases) forgetBases()
        for (e in refused) put("refused", null, Kept.serializer(), e)
        meta(meta)
    }
    override suspend fun forget(refused: List<String>): Unit = tx { for ((id, e) in all("refused", Kept.serializer())) if (e.op.id in refused) delete("refused", "id = $id", null) }
    /** Signing in or out must not get stuck on a damaged file: mend it and do it again. */
    override suspend fun wipe(meta: Meta, keepWaiting: Boolean) =
        try { wipeOnce(meta, keepWaiting) } catch (e: SQLiteDatabaseCorruptException) { damaged = true; read(); wipeOnce(meta, keepWaiting) }
    private suspend fun wipeOnce(meta: Meta, keepWaiting: Boolean): Unit = tx {
        delete("lists", null, null); delete("items", null, null)
        if (keepWaiting) forgetBases() else { delete("waiting", null, null); delete("refused", null, null) }
        meta(meta)
    }
    fun close() = helper.close()
}

/** Locks the sign-in token with a key that never leaves the phone's secure hardware (Android Keystore). */
class Safe(private val alias: String = "inklists") {
    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build())
        }.generateKey()
    }
    fun forget() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(alias)
    fun lock(plain: String): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        return Base64.encodeToString(c.iv + c.doFinal(plain.encodeToByteArray()), Base64.NO_WRAP)
    }
    /** Throws when the key is gone or the text was changed. */
    fun open(locked: String): String {
        val b = Base64.decode(locked, Base64.NO_WRAP)
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, b, 0, 12)) }
        return c.doFinal(b, 12, b.size - 12).decodeToString()
    }
}

fun phoneClock(context: Context): () -> Moment {
    val boot = Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, -1)
    return { Moment(System.currentTimeMillis(), SystemClock.elapsedRealtime(), boot) }
}

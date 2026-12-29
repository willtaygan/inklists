package org.inklists.core

import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean

// The phone's half of syncing, ported from public/static/core.js: what the server last said, plus this phone's edits
// still waiting to go. No Android code, so the tests drive exactly what the phone runs.

const val MAX_OPS = 200

/** A moment: the phone's clock, and the time since it started ([up]) in its [boot]th run, which nobody can set wrong. */
data class Moment(val wall: Long, val up: Long = 0, val boot: Int = -1)

/** What an edit was about, in the names of that moment: after a restore the rows they came from may be gone. Never sent. */
@Serializable
data class About(val text: String? = null, val list: String? = null)

/** An edit as kept on the phone: the edit, and when it was made by the time since the phone started. [status]: why it was refused. */
@Serializable
data class Kept(val op: Op, val up: Long = 0, val boot: Int = -1, val about: About? = null, val status: String? = null)

class Waiting(val key: Long, val kept: Kept) { val op get() = kept.op }
/** [refused]: edits the server could not keep, until the person has read them: this phone may hold the only copy. */
class Saved(val meta: Meta, val lists: List<ListRow>, val items: List<ItemRow>, val waiting: List<Waiting>, val refused: List<Kept> = emptyList())

/** Each method is one transaction: it happens completely or not at all. */
interface Storage {
    suspend fun read(): Saved
    suspend fun add(edits: List<Kept>): List<Waiting>
    /** [dropLists] and [dropItems] leave the phone before [lists] and [items] come in. [forgetBases]: the revisions the waiting edits were based on mean nothing any more, so set each `base` to 0. */
    suspend fun commit(reset: Boolean, lists: List<ListRow>, items: List<ItemRow>, sent: List<Long>, meta: Meta, forgetBases: Boolean, refused: List<Kept> = emptyList(), dropLists: List<String> = emptyList(), dropItems: List<String> = emptyList())
    /** The person has read these refused edits. */
    suspend fun forget(refused: List<String>)
    /** Signing in or out: take the lists off this phone. Kept edits forget their bases; without [keepWaiting] the refused ones go too. */
    suspend fun wipe(meta: Meta, keepWaiting: Boolean)
}

/** An edit before it is saved. */
data class Change(
    val type: String,
    val target: String,
    val set: Map<String, JsonElement>,
    val create: Boolean = false,
    val list: String? = null,
    val onlyIfDone: Boolean = false,
    val undoes: String? = null,
)

/** What was saved, and the changes that would undo it. */
class Edited(val ops: List<Op>, val undo: List<Change>)

/** What to show: the server's rows with this phone's waiting edits on top. */
class View(val meta: Meta, val lists: Map<String, ListRow>, val items: Map<String, ItemRow>, val waiting: Int, val refused: List<Kept> = emptyList()) {
    /** What the server could not keep, in words, one for each item or list. Removing what is gone lost nothing; a removal that was rejected did not happen. */
    val lost: List<String> = refused.groupBy { it.op.target }.values.mapNotNull { edits ->
        val set = edits.flatMap { it.op.set.entries }.associate { it.key to (it.value as? JsonPrimitive) }
        fun on(k: String) = set[k]?.content == "true"
        if (on("deleted") && edits.none { it.status == "rejected" }) return@mapNotNull null
        val isItem = edits.first().op.type == "item"
        val name = (set["text"] ?: set["name"])?.content ?: edits.firstNotNullOfOrNull { it.about?.text } ?: if (isItem) "An item" else "A list"
        val list = edits.firstNotNullOfOrNull { it.about?.list }.takeIf { isItem }
        name + (if (list != null) " ($list)" else "") + (if (on("done")) ", completed" else "") + (if (on("deleted")) ", removed" else "") + if (on("archived")) ", archived" else ""
    }
    /** What signing out, or in as somebody else, would drop: not sent yet, or refused and not read yet. */
    val unsaved get() = waiting + lost.size
}

/** What a sync has to tell the person, besides [View.lost]: whether an undo was left out, and the lists no longer shared with them. */
class Heard { var undoLeftOut = false; val unshared = mutableListOf<ListRow>() }

fun Kept.noBase() = copy(op = op.copy(base = 0))

fun newId(): String = UUID.randomUUID().toString()

/** Apply one waiting edit to a copy of the rows, the way the server will if nobody else changed them. */
private fun overlay(lists: MutableMap<String, ListRow>, items: MutableMap<String, ItemRow>, op: Op) {
    fun text(k: String) = (op.set[k] as? JsonPrimitive)?.content
    fun flag(k: String) = (op.set[k] as? JsonPrimitive)?.boolean
    if (op.type == "list") {
        val row = lists[op.target]
        if (op.create) {
            if (row == null) lists[op.target] = ListRow(op.target, text("name") ?: "", flag("archived") ?: false, "me", op.madeAt)
        } else if (row != null) {
            lists[op.target] = row.copy(name = text("name") ?: row.name, archived = flag("archived") ?: row.archived)
        }
        return
    }
    val row = items[op.target]
    if (op.create) {
        if (row == null) items[op.target] = ItemRow(op.target, op.list ?: "", text("text") ?: "", flag("done") ?: false, createdAt = op.madeAt)
        return
    }
    if (row == null || (op.onlyIfDone && !row.done)) return
    items[op.target] = row.copy(
        text = text("text") ?: row.text,
        done = flag("done") ?: row.done, doneAt = if ("done" in op.set) op.madeAt else row.doneAt,
        deleted = flag("deleted") ?: row.deleted, deletedAt = if ("deleted" in op.set) op.madeAt else row.deletedAt,
    )
}

class Store(
    private val storage: Storage,
    private val clock: () -> Moment = { Moment(System.currentTimeMillis()) },
    private val send: suspend (Meta, SyncRequest) -> SyncReply,
) {
    /** Held only while the phone's own copy is read or changed, so an edit never waits for the network. */
    private val copy = Mutex()
    /** One at a time: syncing, signing in, signing out. */
    private val alone = Mutex()

    private var saved = Saved(Meta(), emptyList(), emptyList(), emptyList())
    private val shown = MutableStateFlow(View(Meta(), emptyMap(), emptyMap(), 0))
    val view: StateFlow<View> = shown

    suspend fun load() = copy.withLock { reload() }

    private suspend fun reload() = take(storage.read())

    private fun take(s: Saved) {
        saved = s
        val lists = s.lists.associateByTo(LinkedHashMap()) { it.id }
        val items = s.items.associateByTo(LinkedHashMap()) { it.id }
        for (w in s.waiting) overlay(lists, items, w.op)
        shown.value = View(s.meta, lists, items, s.waiting.size, s.refused)
    }

    /**
     * Save an edit on the phone. It is safe once this returns, with or without a signal. What already looks that way is left
     * out: a second tap before the screen has changed must not become the edit that Undo takes back.
     */
    suspend fun edit(changes: List<Change>): Edited = copy.withLock {
        val before = shown.value
        val at = clock()
        val ops = changes.map { it.copy(set = it.set.mapValues { (k, v) -> checked(k, v) }) }.filter { it.create || !alreadySo(it, before) }.map { Op(newId(), it.type, it.target, it.set, at.wall, saved.meta.cursor, it.create, it.list, it.onlyIfDone, it.undoes) }
        if (ops.isEmpty()) return@withLock Edited(ops, emptyList())
        val rows = storage.add(ops.map { Kept(it, at.up, at.boot, about(it, before, ops)) })
        take(Saved(saved.meta, saved.lists, saved.items, saved.waiting + rows, saved.refused))
        Edited(ops, ops.mapNotNull { opposite(it, before) })
    }

    private fun about(op: Op, v: View, with: List<Op>): About {
        // The list may be made in the same step.
        fun list(id: String?) = v.lists[id]?.name ?: (with.firstOrNull { it.type == "list" && it.target == id }?.set?.get("name") as? JsonPrimitive)?.content
        return if (op.type == "list") About(v.lists[op.target]?.name) else v.items[op.target].let { About(it?.text, list(it?.list ?: op.list)) }
    }

    /** The person has read what the server could not keep. */
    suspend fun forget(refused: List<Kept>) = copy.withLock { storage.forget(refused.map { it.op.id }); reload() }

    private fun alreadySo(c: Change, v: View): Boolean {
        val now = if (c.type == "item") v.items[c.target]?.let { mapOf("text" to JsonPrimitive(it.text), "done" to JsonPrimitive(it.done), "deleted" to JsonPrimitive(it.deleted)) }
            else v.lists[c.target]?.let { mapOf("name" to JsonPrimitive(it.name), "archived" to JsonPrimitive(it.archived)) }
        return now != null && c.set.all { (k, value) -> now[k] == value }
    }

    private fun checked(field: String, value: JsonElement): JsonElement {
        val max = when (field) { "text" -> MAX_ITEM; "name" -> MAX_LIST; else -> return value }
        val t = tidy((value as JsonPrimitive).content)
        require(t.isNotEmpty() && lengthOf(t) <= max) { "$field must be 1 to $max characters" }
        return JsonPrimitive(t)
    }

    /** A rename cannot be undone: another person's name for it, not yet seen here, would be lost with it. */
    private fun opposite(op: Op, before: View): Change? {
        if (op.type != "item" || (!op.create && "text" in op.set)) return null
        val row = before.items[op.target]
        val back = if (op.create) mapOf("deleted" to JsonPrimitive(true)) else if (row == null) return null else op.set.keys.associateWith {
            JsonPrimitive(if (it == "done") row.done else row.deleted)
        }
        return Change("item", op.target, back, undoes = op.id)
    }

    /**
     * Save an undo made by [edit]. An added item that someone else has changed since is theirs too, so it stays. The server
     * cannot tell, so [sync] looks once more just before sending. The server itself leaves alone every other kind of change
     * someone has made since.
     * Returns false when there was nothing left to undo.
     */
    suspend fun undo(changes: List<Change>): Boolean {
        val v = shown.value
        val still = changes.filter { c ->
            val row = v.items[c.target]
            row != null && !(c.set["deleted"] == JsonPrimitive(true) && row.changedBy != null && row.changedBy != v.meta.me?.id)
        }
        return still.isNotEmpty() && edit(still).ops.isNotEmpty()
    }
    private fun takesBackAnAdd(op: Op) = op.type == "item" && op.undoes != null && op.set["deleted"] == JsonPrimitive(true)
    private fun changedByOthers(id: String) = saved.items.any { it.id == id && it.changedBy != null && it.changedBy != saved.meta.me?.id }

    /** Send what is waiting and collect what is new. Adds to [seen] the ids of items other people changed. */
    suspend fun sync(seen: MutableSet<String> = mutableSetOf(), heard: Heard = Heard()): Set<String> = alone.withLock {
        var checked = -1L // the last undo of an add that was held against fresh news
        while (true) {
            val (meta, next) = copy.withLock { saved.meta to saved.waiting.take(MAX_OPS) }
            // Send what comes before such an undo, and with the news that brings decide whether it still stands.
            val undo = next.firstOrNull { it.key > checked && takesBackAnAdd(it.op) }
            val batch = if (undo == null) next else next.takeWhile { it !== undo }
            if (!meta.signedIn) return@withLock seen
            val reply = try {
                val now = clock()
                send(meta, SyncRequest(meta.epoch, meta.cursor, now.wall, batch.map { sending(it.kept, now) }))
            } catch (e: Refused) {
                if (e.signedOut) copy.withLock { signedOut() }
                throw e
            }
            val me = reply.me ?: meta.me
            val refused = reply.results.filter { it.status == "gone" || it.status == "rejected" }.associate { it.id to it.status }
            val fits = copy.withLock {
                // The phone's copy was read afresh meanwhile (it had been damaged): this reply does not fit it. Ask again.
                if (saved.meta != meta) return@withLock false
                // Lists no longer shared with this person leave the phone, items and all. Waiting edits to them stay, to be answered `gone`.
                val had = saved.items.associateBy { it.id }; val hadLists = saved.lists.associateBy { it.id }
                val dropped = reply.listIds?.toSet()?.let { mine -> saved.lists.filter { it.id !in mine } } ?: emptyList()
                val gone = dropped.map { it.id }.toSet()
                // Sharing a list sends all its items again: only what looks different is new. Nor is a whole list that has just come.
                if (!reply.reset) for (i in reply.items) had[i.id].let { was ->
                    val same = was != null && was.text == i.text && was.done == i.done && was.deleted == i.deleted
                    if (i.changedBy != me?.id && !same && i.list in hadLists) seen += i.id
                }
                storage.commit(reply.reset, reply.lists, reply.items, batch.map { it.key },
                    meta.copy(epoch = reply.epoch, cursor = reply.cursor, me = me), forgetBases = reply.epoch != meta.epoch, refused = batch.map { it.kept }.filter { it.op.id in refused }.map { it.copy(status = refused[it.op.id]) }, dropLists = gone.toList(), dropItems = saved.items.filter { it.list in gone }.map { it.id })
                heard.unshared += dropped
                reload()
                if (undo != null) {
                    checked = undo.key
                    if (changedByOthers(undo.op.target)) {
                        storage.commit(false, emptyList(), emptyList(), listOf(undo.key), saved.meta, forgetBases = false)
                        reload(); heard.undoLeftOut = true
                    }
                }
                true
            }
            if (!fits) continue
            if (undo == null && batch.size < MAX_OPS) return@withLock seen
        }
        @Suppress("UNREACHABLE_CODE") seen
    }

    /** If the phone's clock was corrected since the edit, date the edit by the corrected clock. */
    private fun sending(e: Kept, now: Moment) =
        if (e.boot < 0 || e.boot != now.boot) e.op else e.op.copy(madeAt = now.wall - (now.up - e.up).coerceAtLeast(0))

    /** The server ended this phone's sign-in: take the lists off it, but keep unsent edits for the same person. */
    private suspend fun signedOut() {
        storage.wipe(Meta(me = saved.meta.me, server = saved.meta.server), keepWaiting = true)
        reload()
    }

    /** The token can no longer be read (a phone moved or reset its key store): the same as being signed out. */
    suspend fun forgetToken() = alone.withLock { copy.withLock { signedOut() } }

    /**
     * Person ids are random, so the same id means the same person of the same household, whatever the address is now. The
     * same name at the same address is the same person too, removed and added again. Returns how many edits of
     * somebody else, not sent or not read yet, this took off the phone.
     */
    suspend fun enter(server: String, token: String, person: Person): Int = alone.withLock {
        copy.withLock {
            val before = saved.meta
            val keep = before.me?.id == person.id || (before.server == server && before.me?.name.equals(person.name, ignoreCase = true))
            val lost = if (keep) 0 else shown.value.unsaved
            storage.wipe(Meta(me = person, server = server, token = token), keep)
            reload()
            lost
        }
    }

    /** The person signed out, agreeing to lose [losing] edits, not sent or not read yet. If there are more by now, they are kept. */
    suspend fun leave(losing: Int) = alone.withLock {
        copy.withLock {
            if (shown.value.unsaved > losing) signedOut() else { storage.wipe(Meta(server = saved.meta.server), keepWaiting = false); reload() }
        }
    }
}

/** For tests: the same behaviour as the phone's database, in memory. */
class MemoryStorage : Storage {
    private var meta = Meta()
    private val lists = LinkedHashMap<String, ListRow>()
    private val items = LinkedHashMap<String, ItemRow>()
    private var waiting = listOf<Waiting>()
    private var refused = listOf<Kept>()
    private var key = 0L
    override suspend fun read() = Saved(meta, lists.values.toList(), items.values.toList(), waiting, refused)
    override suspend fun add(edits: List<Kept>) = edits.map { Waiting(++key, it) }.also { waiting = waiting + it }
    override suspend fun commit(reset: Boolean, lists: List<ListRow>, items: List<ItemRow>, sent: List<Long>, meta: Meta, forgetBases: Boolean, refused: List<Kept>, dropLists: List<String>, dropItems: List<String>) {
        if (reset) { this.lists.clear(); this.items.clear() }
        this.lists -= dropLists.toSet(); this.items -= dropItems.toSet()
        lists.forEach { this.lists[it.id] = it }
        items.forEach { this.items[it.id] = it }
        waiting = waiting.filter { it.key !in sent }
        if (forgetBases) waiting = waiting.map { Waiting(it.key, it.kept.noBase()) }
        this.refused += refused
        this.meta = meta
    }
    override suspend fun forget(refused: List<String>) { this.refused = this.refused.filter { it.op.id !in refused } }
    override suspend fun wipe(meta: Meta, keepWaiting: Boolean) {
        lists.clear(); items.clear()
        waiting = if (keepWaiting) waiting.map { Waiting(it.key, it.kept.noBase()) } else emptyList()
        if (!keepWaiting) refused = emptyList()
        this.meta = meta
    }
}

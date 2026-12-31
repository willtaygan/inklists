package org.inklists.app

import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.security.GeneralSecurityException
import java.security.ProviderException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import org.inklists.core.*

private const val RETRY_MS = 30_000L

/** What a page did: the words typed, whether to leave the page then, and whether it is saved (null: not known yet). */
class Saving(val typed: String = "", val leave: Boolean = true, val done: Boolean? = null)

/** One per app: the store, when to sync, and what Undo and New mean right now. Everything here runs on the main thread. */
class InkLists : Application() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val safe = Safe()
    private val api = Api(if (Build.MANUFACTURER.contains("mudita", true)) "Mudita Kompakt" else "${Build.MANUFACTURER} ${Build.MODEL}".take(60))
    private lateinit var storage: SqliteStorage
    lateinit var store: Store private set

    /** null until the lists are read from the phone, then whether that worked. */
    var ready by mutableStateOf<Boolean?>(null); private set
    /** Why the last sync failed, in a few words, or nothing. */
    var problem by mutableStateOf(""); private set
    /** True while the person is waiting for the Refresh button. */
    var refreshing by mutableStateOf(false); private set
    /** Something to tell the person, until they do the next thing. */
    var notice by mutableStateOf("")
    /** Items other people changed, not looked at yet. */
    val news = mutableStateMapOf<String, Unit>()
    /** The last thing done here, if it can be undone, and in which list. */
    var undo by mutableStateOf<Pair<String, List<Change>>?>(null); private set

    /** Whether lists show their completed items: one choice for this phone, kept here and never sent. */
    var showCompleted by mutableStateOf(false); private set
    private val choices by lazy { getSharedPreferences("choices", MODE_PRIVATE) }
    fun showCompleted(show: Boolean) { showCompleted = show; choices.edit().putBoolean("showCompleted", show).apply() }

    /** What pages are waiting to have saved, by visit. Kept here because Android may start the screen again meanwhile. */
    val saves = mutableStateMapOf<String, Saving>()

    /** Lists just taken off this phone because they are no longer shared with this person, until their pages are closed. */
    var unshared by mutableStateOf<List<ListRow>>(emptyList())

    private val wanted = Channel<Unit>(Channel.CONFLATED)
    private val editing = Mutex()
    private var visible = false
    private var retry: Job? = null
    /** A network arrived since the last sync began. */
    private var signal = false

    override fun onCreate() {
        super.onCreate()
        showCompleted = choices.getBoolean("showCompleted", false)
        storage = SqliteStorage(this)
        store = Store(storage, phoneClock(this)) { meta, request -> api.sync(meta.server, token(meta), request) }
        open()
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) { scope.launch { signal = true; if (visible && problem.isNotEmpty()) sync() } }
        })
    }

    private fun open() {
        ready = null
        scope.launch {
            ready = try { store.load(); storage.mended = false; tellLost(); true } catch (e: Exception) { if (e is CancellationException) throw e; false }
            if (ready == true) for (x in wanted) syncNow()
        }
    }

    /** The phone's file was found damaged: start afresh from what could be saved of it. True if that was needed, and worked. */
    private suspend fun mended(): Boolean {
        if (storage.damaged) try { store.load() } catch (e: Exception) { if (e is CancellationException) throw e; return false }
        if (!storage.mended) return false
        storage.mended = false; undo = null; tellLost(); sync()
        return true
    }
    private fun tellLost() { if (storage.lost) { storage.lost = false; notice = "The lists saved on this phone were damaged. Changes it had not sent yet may be lost." } }

    private fun token(meta: Meta): String = try { safe.open(meta.token!!) } catch (e: GeneralSecurityException) { throw KeyLost() } catch (e: IllegalArgumentException) { throw KeyLost() }
    private class KeyLost : Exception()

    // ---- Keeping in step: on opening, after an edit, and on Refresh. Never on a timer, except to send what could not be sent. ----
    fun sync() { wanted.trySend(Unit) }
    fun refresh() { refreshing = true; notice = ""; sync() }
    fun shown() { visible = true; if (ready == false) open(); sync() }
    fun hidden() { visible = false; retry?.cancel() }

    private suspend fun syncNow() {
        retry?.cancel(); signal = false
        if (!store.view.value.meta.signedIn) { refreshing = false; return }
        val seen = mutableSetOf<String>(); val heard = Heard()
        try {
            store.sync(seen, heard)
            problem = ""
            mended()
        } catch (e: Refused) {
            if (e.signedOut) forgetSession(SIGNED_OUT) else problem = if (e.status == 0) OFFLINE else "InkLists is not answering"
        } catch (_: KeyLost) {
            forgetSession("This phone can no longer open its sign-in. Please sign in again.")
            try { store.forgetToken() } catch (e: Exception) { if (e is CancellationException) throw e; problem = FULL }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            if (!mended()) problem = FULL
        } finally { refreshing = false }
        if (heard.undoLeftOut) notice = LEFT_ALONE
        if (heard.unshared.isNotEmpty()) { unshared += heard.unshared; if (heard.unshared.any { it.id == undo?.first }) undo = null }
        if (store.view.value.meta.signedIn) for (id in seen) news[id] = Unit
        if (problem.isEmpty() || !visible) return
        if (signal) sync() // this try was on the old network
        else if (store.view.value.waiting > 0) retry = scope.launch { delay(RETRY_MS); sync() }
    }

    private fun forgetSession(why: String) { undo = null; news.clear(); unshared = emptyList(); problem = ""; notice = why }

    // ---- Edits and Undo ----
    /** Save edits, then send them. Undo offers to take back the last ones in [list]; changes that cannot be undone end it. */
    fun edit(list: String?, changes: List<Change>, say: String = "") = edit(list, changes, "", Saving(), say)
    /** The same, for a page that waits until it is saved: see [saves]. [say]: what to tell the person then. */
    fun edit(list: String?, changes: List<Change>, visit: String, waits: Saving, say: String = "") {
        fun over(ok: Boolean) { if (saves[visit] === waits) saves[visit] = Saving(waits.typed, waits.leave, ok) }
        if (visit.isNotEmpty()) saves[visit] = waits
        saving({ over(false) }) {
            val done = store.edit(changes)
            if (done.ops.isNotEmpty()) undo = if (list != null && done.undo.isNotEmpty()) list to done.undo else null
            over(true); notice = say
        }
    }
    fun undoLast() = saving {
        val last = undo ?: return@saving // a double tap undoes one thing: the second finds nothing
        // Taking back an add removes something: say what, in case a tap since then did not count and this was not what was meant.
        val added = last.second.firstOrNull { it.set["deleted"] == JsonPrimitive(true) }?.let { store.view.value.items[it.target]?.text }
        if (!store.undo(last.second)) notice = LEFT_ALONE else if (added != null) notice = "Removed “${added.take(40)}”."
        undo = null
    }
    /** The person has read what the server could not keep. */
    fun read(refused: List<Kept>) = saving { store.forget(refused) }
    private fun saving(failed: () -> Unit = {}, work: suspend () -> Unit) {
        scope.launch {
            editing.withLock {
                notice = ""
                try { work(); sync() } catch (e: Exception) { if (e is CancellationException) throw e; val fresh = mended(); if (!fresh || notice.isEmpty()) notice = if (fresh) AGAIN else NOT_SAVED; failed() }
            }
        }
    }

    // ---- Who sees a list. The server decides, so these need a signal. Both throw Refused, with words to show. ----
    /** One at a time, in the order they were asked: a slow Save must not land after a later one and win. */
    private val asks = Mutex()
    suspend fun sharing(list: String): Sharing = asks.withLock {
        syncNow() // the server has to know a list that was just made here
        if (problem.isNotEmpty()) throw Refused(0, "no_answer", if (problem == OFFLINE) NO_SIGNAL else "$problem. Try again later.")
        asking { server, token -> api.sharing(server, token, list) }
    }
    /**
     * Goes on if the person leaves the page meanwhile: the server may do it all the same, and then this phone has to hear of it.
     * Returns whether this phone has heard since who sees the list; if not, its copy may still say the old thing.
     */
    suspend fun share(list: String, with: JsonElement?, othersAdd: Boolean? = null): Boolean = saving { server, token -> if (with != null || othersAdd != null) api.share(server, token, list, with, othersAdd) }
    suspend fun addPeople(list: String, people: List<String>): Boolean = saving { server, token -> api.addPeople(server, token, list, people) }
    private suspend fun saving(call: suspend (String, String) -> Unit): Boolean = scope.async { asks.withLock { asking(call); syncNow(); if (!store.view.value.meta.signedIn) throw Refused(401, "signed_out", SIGNED_OUT); problem.isEmpty() } }.await()
    /** Goes on if Android closes the screen meanwhile. Throws Refused, with words to show. */
    suspend fun invite(name: String): Invited = scope.async { asking { server, token -> api.invite(server, token, name) } }.await()
    private suspend fun <T> asking(call: suspend (String, String) -> T): T {
        val meta = store.view.value.meta
        if (!meta.signedIn) throw Refused(401, "signed_out", SIGNED_OUT)
        try { return call(meta.server, token(meta)) } catch (e: Refused) {
            // Signed out: this hears the same if it is still so, and takes care of it. No answer: it may have been saved all the
            // same, so look; without a signal, the list then says that it shows what this phone last saw.
            if (e.signedOut || e.status == 0) sync()
            throw if (e.status == 0) Refused(0, e.error, NO_SIGNAL) else e
        } catch (_: KeyLost) { sync(); throw Refused(0, "key_lost", "This phone can no longer open its sign-in.") }
    }

    /** The person has seen this list: its New labels are done. */
    fun looked(list: String) { for ((id, i) in store.view.value.items) if (i.list == list) news.remove(id) }

    // ---- Signing in and out. Each returns what to tell the person, or null when it worked. ----
    suspend fun signIn(address: String, name: String, password: String): String? = entering {
        val server = serverAddress(address, BuildConfig.DEBUG)
        server to api.login(server, name.trim(), password)
    }
    suspend fun checkInvite(link: String): Pair<Invite, String> { val i = inviteLink(link, BuildConfig.DEBUG); return i to api.checkInvite(i) }
    suspend fun acceptInvite(invite: Invite, password: String): String? = entering { invite.server to api.acceptInvite(invite, password) }
    private suspend fun entering(call: suspend () -> Pair<String, SignedIn>): String? = trying {
        // Tried before an invite is used up for nothing. A damaged key would block signing in for good, so make a new one.
        try { safe.open(safe.lock("test")) } catch (_: Exception) { safe.forget(); safe.open(safe.lock("test")) }
        val (server, r) = call()
        val who = store.view.value.meta.me?.name
        val lost = store.enter(server, safe.lock(r.token), r.person)
        undo = null; news.clear(); problem = ""
        notice = if (lost == 0) "" else "${if (lost == 1) "1 change" else "$lost changes"} by $who, not saved yet, ${if (lost == 1) "was" else "were"} removed from this phone."
        sync()
    }

    /** Send what can be sent. Returns how many edits signing out would still lose. */
    suspend fun sendBeforeLeaving(): Int { if (store.view.value.waiting > 0) syncNow(); return store.view.value.unsaved }
    /** [anyway]: the person knows InkLists cannot be told now, and wants the lists off this phone all the same. */
    suspend fun signOut(losing: Int, anyway: Boolean): String? = trying {
        val meta = store.view.value.meta
        if (meta.signedIn) {
            try { api.logout(meta.server, token(meta)) } catch (e: Refused) { if (!e.signedOut && !anyway) throw e } catch (_: KeyLost) {}
        }
        store.leave(losing)
        forgetSession("")
    }

    private suspend fun trying(work: suspend () -> Unit): String? = try { work(); null }
        catch (e: BadAddress) { e.message } catch (e: Refused) { e.message }
        catch (e: GeneralSecurityException) { UNSAFE } catch (e: ProviderException) { UNSAFE }
        catch (e: Exception) { if (e is CancellationException) throw e; NOT_SAVED }

    private companion object {
        const val OFFLINE = "Offline"
        const val SIGNED_OUT = "You were signed out of InkLists."
        const val NO_SIGNAL = "There is no connection. Try again when you have a signal."
        const val LEFT_ALONE = "Someone else has changed that since, so it was left alone."
        const val AGAIN = "That was not saved. Please try again."
        const val UNSAFE = "This phone's secure storage is not working. Restart the phone and try again."
        const val FULL = "This phone could not save the lists"
        const val NOT_SAVED = "This phone could not save that. Free some space and try again."
    }
}

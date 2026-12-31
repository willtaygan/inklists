package org.inklists.app

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.os.SystemClock
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Icon
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.mudita.mmd.components.checkbox.TriStateCheckboxMMD
import com.mudita.mmd.components.radio_button.RadioButtonMMD
import com.mudita.mmd.components.text.TextMMD
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.inklists.core.*

private const val KEEP_REMOVED_MS = 30 * 86_400_000L

private fun item(id: String, field: String, value: Boolean, onlyIfDone: Boolean = false) = Change("item", id, mapOf(field to JsonPrimitive(value)), onlyIfDone = onlyIfDone)
private fun changes(n: Int) = if (n == 1) "1 change" else "$n changes"
private val byAge = compareBy<ItemRow>({ it.createdAt }, { it.id })

/** What is wrong with a name or an item, or null. The box may hold anything; only what the server accepts is saved. */
private fun wrong(text: String, max: Int) = lengthOf(tidy(text)).let { if (it > max) "That is ${it - max} characters too long. The most is $max." else null }

/** Goes below the rows, never above: it comes and goes by itself, and must not move a row from under a finger. */
@Composable
private fun Status(app: InkLists, view: View) {
    val p = app.problem
    Notice(app.notice, below = true)
    Notice(if (p.isEmpty()) "" else if (view.waiting > 0) "$p. ${changes(view.waiting)} will be sent later." else "$p. Showing what this phone last saw.", below = true)
}

/** What the server could not keep: this phone may hold the only copy, so it stays until the person has read it. */
@Composable
fun LostPage(app: InkLists, view: View) = Page("Not saved", changes = view.lost, buttons = { MainButton("OK") { app.read(view.refused) } }) {
    Notice(app.notice)
    Words("InkLists could not keep these changes. The list or item may be gone, or no longer shared with you. Add them again if you still need them.")
    HorizontalLine()
    for (l in view.lost) Words(l, bold = true)
}

// ---- Signing in ----
@Composable
fun Welcome(app: InkLists, view: View) {
    var useInvite by rememberSaveable { mutableStateOf(false) }
    val kept = rememberSaveableStateHolder() // the address and name stay typed in while looking for an invite
    if (useInvite) InvitePage(app, view) { useInvite = false } else kept.SaveableStateProvider("sign-in") { SignInPage(app, view) { app.notice = ""; useInvite = true } }
}

/** Somebody else signing in here would remove this person's unsent edits, so say whose they are first. */
@Composable
private fun Unsent(view: View) {
    val me = view.meta.me
    if (me != null && view.unsaved > 0) Notice("${changes(view.unsaved)} by ${me.name} ${if (view.unsaved == 1) "is" else "are"} not saved yet. Sign in as ${me.name} to keep ${if (view.unsaved == 1) "it" else "them"}.")
}
/** Asks once before a sign-in that may be somebody else's drops this person's edits. */
private class Agree {
    private var to = ""; private var at = 0L
    /** What to ask first, or null to go on. */
    fun ask(view: View, name: String, server: String?): String? {
        val me = view.meta.me
        if (me == null || server == null || view.unsaved == 0 || (server == view.meta.server && tidy(name).equals(me.name, ignoreCase = true))) return null
        val what = "If this is not ${me.name}, ${changes(view.unsaved)} by ${me.name} will be lost. Press again to go on."
        val now = SystemClock.uptimeMillis()
        if (what == to && now >= at + STRAY_MS) return null
        if (what != to) { to = what; at = now }
        return what
    }
}

@Composable
private fun SignInPage(app: InkLists, view: View, onInvite: () -> Unit) {
    val scope = rememberCoroutineScope()
    var address by rememberSaveable { mutableStateOf(view.meta.server.removePrefix("https://")) }
    var name by rememberSaveable { mutableStateOf(view.meta.me?.name ?: "") }
    var password by remember { mutableStateOf("") }
    var error by remember { mutableStateOf(Say()) }
    var busy by remember { mutableStateOf(false) }
    val agree = remember { Agree() }
    fun go() {
        if (busy) return
        if (name.isBlank() || password.isEmpty()) { error = Say("Type your username and password."); return }
        val ask = agree.ask(view, name, try { serverAddress(address, BuildConfig.DEBUG) } catch (_: BadAddress) { null })
        if (ask != null) { error = Say(ask); return }
        busy = true; error = Say(); app.notice = ""
        scope.launch { error = Say(app.signIn(address, name, password) ?: ""); busy = false }
    }
    Page("Sign in", error = error, buttons = { OtherButton("Use invite") { if (!busy) onInvite() }; MainButton(if (busy) "Signing in…" else "Sign in", ::go) }) {
        Notice(app.notice); Unsent(view)
        Box("Server address", address, { address = it }, type = KeyboardType.Uri)
        Box("Username", name, { name = it }, correct = false, capitals = KeyboardCapitalization.Words)
        Box("Password", password, { password = it }, secret = true, onDone = ::go)
        Words("New here? Ask for an invite link. Forgot your password? Open InkLists in a web browser.", small = true)
    }
}

@Composable
private fun InvitePage(app: InkLists, view: View, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    var link by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var again by remember { mutableStateOf<String?>(null) } // null until the first one is typed: two boxes do not fit above the keyboard
    var found by remember { mutableStateOf<Pair<Invite, String>?>(null) }
    var error by remember { mutableStateOf(Say()) }
    var busy by remember { mutableStateOf(false) }
    val agree = remember { Agree() }
    fun back() { if (!busy) { error = Say(); if (again != null) again = null else if (found != null) { found = null; password = "" } else onBack() } }
    BackHandler { back() }
    fun go() {
        if (busy) return
        val invite = found?.first
        if (invite != null && lengthOf(password) < 8) { error = Say("Use at least 8 characters."); return }
        if (invite != null && again == null) { error = Say(); again = ""; return }
        if (invite != null && again != password) { error = Say("The passwords are not the same."); return }
        val ask = found?.let { agree.ask(view, it.second, it.first.server) }
        if (ask != null) { error = Say(ask); return }
        busy = true; error = Say()
        scope.launch {
            if (invite != null) error = Say(app.acceptInvite(invite, password) ?: "")
            else try { found = app.checkInvite(link) } catch (e: CancellationException) { throw e } catch (e: Exception) { error = Say(e.message ?: "That did not work.") }
            busy = false
        }
    }
    val f = found
    Page(if (f == null) "Use an invite" else "Hello, ${f.second}", error = error, changes = listOf(f == null, again == null), buttons = { OtherButton("Back", ::back); MainButton(if (busy) "One moment…" else if (again == null) "Next" else "Save", ::go) }) {
        Unsent(view)
        if (f == null) {
            Box("Invite link", link, { link = it }, focus = true, type = KeyboardType.Uri, onDone = ::go)
            Words("Copy the whole link you were sent, then hold a finger in the box and choose Paste.")
        } else if (again == null) {
            // Whose server gets it: an invite link can come from anyone.
            Box("New password for ${f.first.server.substringAfter("://")}", password, { password = it }, focus = true, secret = true, onDone = ::go)
            Words("At least 8 characters. You will use it with your username, ${f.second}, to sign in. Your other devices will be signed out.")
        } else key("again") {
            Box("The same password again", again ?: "", { again = it }, focus = true, secret = true, onDone = { if (!again.isNullOrEmpty()) go() }) // not the Done of the box before, pressed twice
        }
    }
}

// ---- Lists ----
@Composable
fun ListsPage(app: InkLists, view: View, nav: Nav, archived: Boolean) {
    val left = remember(view) { view.items.values.filter { !it.deleted }.groupBy { it.list }.mapValues { (_, all) -> all.count { !it.done } } }
    val more = !archived && remember(view) { view.lists.values.any { it.archived } }
    val lists = remember(view) { view.lists.values.filter { it.archived == archived }.sortedWith(compareBy({ it.createdAt }, { it.id })) }
    Page(if (archived) "Archived lists" else "Lists", onBack = if (archived) nav::back else null, action = if (archived) null else "Settings" to { nav.open("settings") }, scroll = false,
        buttons = if (archived) null else ({ OtherButton(if (app.refreshing) "Refreshing…" else "Refresh", app::refresh); MainButton("New list") { nav.open("newlist") } })) {
        if (lists.isEmpty()) Words(if (archived) "No archived lists." else if (view.meta.epoch.isEmpty()) (if (app.problem.isEmpty()) "Getting your lists…" else "Your lists will show here once InkLists can be reached.") else if (more) "No lists here. Look in Archived lists below, or name a new one." else "No lists yet. Make your first one, like “Groceries”.")
        Rows(listOf(lists.map { it.id }, more, app.problem.isEmpty(), app.notice)) {
            items(lists) { l -> val n = left[l.id]; val right = when (n) { null -> "Empty"; 0 -> "All done"; else -> "$n" }; BigRow(l.name, right, rightSays = if (right == "$n") "$n left" else right) { nav.open("list/${l.id}") } }
            if (more) item { BigRow("Archived lists") { nav.open("archived") } }
        }
        Status(app, view)
    }
}

@Composable
fun NewListPage(app: InkLists, nav: Nav) {
    val id = rememberSaveable { newId() }
    TypePage(app, nav, "New list", "Name of the list", "", MAX_LIST, "Make list", then = { nav.replace(it, "list/$id") }) { name, visit ->
        app.edit(null, listOf(Change("list", id, mapOf("name" to JsonPrimitive(name)), create = true)), visit, Saving())
    }
}

@Composable
fun RenamePage(app: InkLists, view: View, nav: Nav, id: String) = TypePage(app, nav, "Rename list", "Name of the list", view.lists[id]?.name ?: "", MAX_LIST, "Save", then = { nav.backFrom(it, 2) }) { name, visit ->
    app.edit(null, listOf(Change("list", id, mapOf("name" to JsonPrimitive(name)))), visit, Saving())
}

private const val TYPED = "Leave without saving? What you typed will be lost."

/** One box and a Save button. What was typed stays until the phone has really saved it: [save] and [other] are given this visit, and so is [then]. */
@Composable
private fun TypePage(app: InkLists, nav: Nav, title: String, label: String, before: String, max: Int, button: String, other: Pair<String, (String) -> Unit>? = null, then: (String) -> Unit, save: (String, String) -> Unit) {
    val here = remember { nav.here }
    val start = rememberSaveable { before } // someone else may rename it while this page is open: Save without typing must not undo that
    var text by rememberSaveable { mutableStateOf(before) }
    var error by remember { mutableStateOf(Say()) }
    val saving = saving(app, here) { then(here) }
    fun go() {
        val t = tidy(text)
        error = Say(wrong(text, max) ?: "")
        if (app.saves[here] != null || error.text.isNotEmpty()) return // so pressing twice makes one list
        if (t.isEmpty() || t == start) return nav.back()
        save(t, here)
    }
    val unsaved = if (!saving && tidy(text).let { it.isNotEmpty() && it != start }) TYPED else ""
    SideEffect { nav.unsaved = unsaved }
    Page(title, onBack = nav::askBack, error = error, buttons = { if (other == null) OtherButton("Cancel", nav::askBack) else OtherButton(other.first) { if (!saving) other.second(here) }; MainButton(button, ::go) }) {
        Notice(app.notice)
        Box(label, text, { if (!closing(app, here)) text = it }, focus = true, showLabel = false, singleLine = false, capitals = KeyboardCapitalization.Sentences, onDone = ::go)
    }
}

@Composable
fun ListPage(app: InkLists, view: View, nav: Nav, id: String) {
    val list = view.lists[id] ?: return Page("InkLists", onBack = nav::back) { Status(app, view); Words("This list is not on this phone. It may be new, or no longer shared with you.") }
    val (completed, open) = remember(view) { view.items.values.filter { it.list == id && !it.deleted }.sortedWith(byAge).partition { it.done } }
    // Someone else can archive it or bring it back: Bring back must not come under a finger on its way to a pencil.
    Page(list.name, onBack = nav::back, scroll = false, changes = list.archived, buttons = {
        OtherButton(if (app.refreshing) "Loading…" else "Refresh", app::refresh)
        // Keeps its place when there is nothing to undo, so the other two never move.
        if (app.undo?.first == id) OtherButton("Undo", app::undoLast) else Spacer(Modifier.weight(1f))
        MainButton("Add") { nav.open("add/$id") }
    }) {
        if (list.archived) Row(Modifier.fillMaxWidth().lineBelow().heightIn(min = rowHeight()), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { Words("This list is archived.", bold = true) }
            Press("Bring back", "Bring back from archive") { app.edit(null, listOf(archive(id, false)), broughtBack(list)) }
        }
        if (open.isEmpty() && completed.isEmpty()) Words("Nothing on this list yet.")
        val show = app.showCompleted
        val alone = list.shared == "me" && open.isEmpty() && completed.isEmpty()
        Rows(listOf(alone, open.map { it.id }, completed.isEmpty(), show, if (show) completed.map { it.id } else null, list.archived, app.problem.isEmpty(), app.notice)) {
            if (alone) item {
                Row(Modifier.fillMaxWidth().lineBelow().heightIn(min = rowHeight()), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.weight(1f)) { Words("Only you can see this list.") }
                    Press("Share", "Share this list") { nav.open("sharing/$id") }
                }
            }
            // No keys: with them, completing the top row would scroll the list down after it.
            items(open) { ItemLine(app, nav, it) }
            fun last() = item { BigRow("List settings", about = SHARED[list.shared]?.get(2) ?: "See who can see this list") { nav.open("options/$id") } }
            if (completed.isEmpty()) return@Rows last()
            // As high as the row it takes the place of, so nothing moves.
            if (open.isEmpty()) item { Box(Modifier.fillMaxWidth().lineBelow().heightIn(min = rowHeight()), Alignment.CenterStart) { Words("Everything here is completed.") } }
            item {
                Row(Modifier.fillMaxWidth().lineBelow().height(rowHeight()), verticalAlignment = Alignment.CenterVertically) {
                    val scale = LocalDensity.current.fontScale // on one line, beside the button
                    TextMMD("Completed (${completed.size})", Modifier.weight(1f).padding(start = SIDE), fontSize = 17.sp * (minOf(scale, 1.4f) / scale), fontWeight = FontWeight.Bold, maxLines = 1)
                    if (!show && completed.any { it.id in app.news }) NewLabel() // someone else completed it, out of sight
                    Press(if (show) "Hide" else "Show", if (show) "Hide completed" else "Show completed") { app.showCompleted(!show) }
                }
            }
            if (!show) return@Rows last()
            items(completed) { ItemLine(app, nav, it) }
            // Down here it can only be pressed when what it removes is on the page.
            item {
                Row(Modifier.fillMaxWidth().lineBelow().height(rowHeight()), Arrangement.End, Alignment.CenterVertically) {
                    Press("Clear completed") { app.edit(id, completed.map { item(it.id, "deleted", true, onlyIfDone = true) }, "Cleared ${completed.size} ${if (completed.size == 1) "item. For 30 days, List settings can restore it" else "items. For 30 days, List settings can restore them"}.") }
                }
            }
            last()
        }
        Status(app, view)
    }
}

/** Press anywhere on the row to complete it, the pencil to edit it. */
@Composable
private fun ItemLine(app: InkLists, nav: Nav, i: ItemRow) = Row(Modifier.fillMaxWidth().lineBelow().height(rowHeight()), verticalAlignment = Alignment.CenterVertically) {
    Row(Modifier.weight(1f).fillMaxHeight().toggleable(i.done, role = Role.Checkbox) { app.edit(i.list, listOf(item(i.id, "done", it))) }.semantics { stateDescription = if (i.done) "Completed" else "Not completed" }.padding(start = SIDE - 2.dp),
        Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        TriStateCheckboxMMD(ToggleableState(i.done), onClick = null)
        TextMMD(i.text, Modifier.weight(1f), fontSize = 18.sp, lineHeight = ROW_LINE_HEIGHT, textDecoration = if (i.done) TextDecoration.LineThrough else null, maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (i.id in app.news) NewLabel()
    }
    Box(Modifier.width(52.dp).fillMaxHeight().clickable(role = Role.Button) { nav.open("item/${i.id}") }.semantics { contentDescription = "Edit ${i.text}" }, Alignment.Center) {
        Icon(painterResource(R.drawable.pencil), null, Modifier.size(24.dp))
    }
}

@Composable
fun AddPage(app: InkLists, view: View, nav: Nav, listId: String) {
    var text by rememberSaveable { mutableStateOf("") }
    var added by rememberSaveable { mutableStateOf("") }
    var error by remember { mutableStateOf(Say()) }
    val here = remember { nav.here }
    val saving = saving(app, here) {
        added = tidy(it.typed)
        if (text == it.typed) text = "" // nothing typed since
        if (it.leave) nav.backFrom(here)
    }
    fun add(leave: Boolean) {
        val t = tidy(text)
        error = Say(wrong(text, MAX_ITEM) ?: "")
        if (app.saves[here] != null || error.text.isNotEmpty()) return
        if (t.isEmpty()) { if (leave) nav.back(); return }
        app.edit(listId, listOf(Change("item", newId(), mapOf("text" to JsonPrimitive(t)), create = true, list = listId)), here, Saving(text, leave))
    }
    val unsaved = if (!saving && tidy(text).isNotEmpty()) TYPED else ""
    SideEffect { nav.unsaved = unsaved }
    Page("Add to ${view.lists[listId]?.name ?: "list"}", onBack = nav::askBack, error = error, buttons = { OtherButton("Done") { add(leave = true) }; MainButton("Add") { add(leave = false) } }) {
        Notice(app.notice)
        Box("Item", text, { if (!closing(app, here)) text = it }, focus = true, showLabel = false, singleLine = false, capitals = KeyboardCapitalization.Sentences, onDone = { add(leave = false) })
        if (added.isNotEmpty()) TextMMD("Added: $added", Modifier.padding(horizontal = SIDE), fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
fun ItemPage(app: InkLists, view: View, nav: Nav, id: String) {
    val i = view.items[id] ?: return Page("Edit item", onBack = nav::back) { Words("This item is not on this phone.") }
    TypePage(app, nav, "Edit item", "Item", i.text, MAX_ITEM, "Save", other = "Remove" to { visit -> app.edit(i.list, listOf(item(id, "deleted", true)), visit, Saving()) }, then = { nav.backFrom(it) }) { text, visit ->
        app.edit(i.list, listOf(Change("item", id, mapOf("text" to JsonPrimitive(text)))), visit, Saving())
    }
}

@Composable
fun OptionsPage(app: InkLists, view: View, nav: Nav, id: String) {
    val list = view.lists[id] ?: return Page("InkLists", onBack = nav::back) { Words("This list is not on this phone.") }
    val here = remember { nav.here }
    val saving = saving(app, here) {
        if (list.archived) { nav.homeFrom(here); app.notice = "“${list.name}” is now under Archived lists." } else { nav.backFrom(here); app.notice = broughtBack(list) }
    }
    val all = list.shared != "me" // archived for one is archived for all who see it
    Page("List settings", onBack = nav::back, changes = list.archived) {
        Notice(app.notice)
        Words(list.name, bold = true)
        HorizontalLine()
        BigRow("Rename list", about = "Everyone who sees it gets the new name.") { nav.open("rename/$id") }
        BigRow("Shared with", about = SHARED[list.shared]?.get(0) ?: "See who can see this list.") { nav.open("sharing/$id") }
        BigRow("Restore removed items", about = "Items removed in the last 30 days.") { nav.open("removed/$id") }
        BigRow(if (list.archived) "Bring back from archive" else "Archive list", about = if (list.archived) (if (all) "Puts it among the lists again, for everyone who sees it." else "Puts it among your lists again.") else if (all) "Puts this list away for everyone who sees it. Nothing is deleted." else "Puts this list away. Nothing is deleted.", opens = false) {
            if (!saving) app.edit(null, listOf(archive(id, !list.archived)), here, Saving())
        }
    }
}

/** In the web app's words. Null, kept since before lists could be private: not known until the server sends the list again. */
private val SHARED = linkedMapOf("me" to listOf("Just me", "Nobody else sees this list.", "Only you can see this list"), "everyone" to listOf("Everyone", "Also people who join later.", "Shared with everyone"),
    "chosen" to listOf("Chosen people", "Only the people you choose.", "Shared with chosen people"))
private fun archive(list: String, away: Boolean) = Change("list", list, mapOf("archived" to JsonPrimitive(away)))
private fun broughtBack(l: ListRow) = "“${l.name}” is back among your lists."
/** Kept as text, so that a choice not yet saved outlives being asked about it, and Android starting the screen again. */
private val keepSharing = Saver<Sharing?, String>({ s -> s?.let { json.encodeToString(Sharing.serializer(), it) } }, { json.decodeFromString(Sharing.serializer(), it) })

/** Who sees a list. Asked and changed on the server, so it needs a signal, and nothing changes before Save. */
@Composable
fun SharingPage(app: InkLists, view: View, nav: Nav, id: String) {
    val list = view.lists[id] ?: return Page("Shared with", onBack = nav::back) { Words("This list is not on this phone. It may be new, or no longer shared with you.") }
    val scope = rememberCoroutineScope()
    val here = remember { nav.here }
    var now by rememberSaveable(stateSaver = keepSharing) { mutableStateOf<Sharing?>(null) }
    var with by rememberSaveable { mutableStateOf("") }
    var chosen by rememberSaveable { mutableStateOf(emptyList<String>()) }
    var lets by rememberSaveable { mutableStateOf(false) } // the others may add people
    var error by remember { mutableStateOf(Say()) }
    var busy by remember { mutableStateOf(false) }
    var inviting by rememberSaveable { mutableStateOf(false) } // went to invite someone: ask again who there is
    var sent by rememberSaveable { mutableStateOf(false) } // and no answer yet, so nobody knows whether the server has it
    fun ask(work: suspend () -> Unit) {
        if (busy) return
        busy = true; error = Say()
        scope.launch { try { work() } catch (e: Refused) { error = Say(e.message); if (e.status != 0) sent = false }; busy = false }
    }
    val s = now
    val others = s?.people?.filter { it.id != view.meta.me?.id } ?: emptyList()
    val adds = s?.canAdd // someone else's list, and its maker lets this person add people
    val other = s != null && (with != s.shared || with == "chosen" && others.any { it.sees != (it.id in chosen) }) // other people than before
    val flipped = s != null && with == "chosen" && lets != s.othersAdd
    val changed = if (adds != null) adds.any { it.id in chosen } else other || flipped
    fun load() = ask { app.sharing(id).let { s ->
        // A choice not saved yet stays, each part by itself: someone may have been added meanwhile.
        val ticked = s.canAdd?.map { it.id }?.filter { it in chosen && adds != null }
        if (!flipped) lets = s.othersAdd
        if (ticked != null) chosen = ticked else if (!other || !s.canChange) { with = s.shared; chosen = s.people.filter { it.sees }.map { it.id } }
        now = s; inviting = false
    } }
    LaunchedEffect(Unit) { if (now == null || inviting) load() }
    LaunchedEffect(app.problem) { if ((now == null || inviting) && app.problem.isEmpty()) load() } // the signal is back
    fun add() {
        val people = adds.orEmpty().filter { it.id in chosen }
        if (people.isEmpty()) { error = Say("Choose at least one person."); return }
        ask {
            sent = true
            app.addPeople(id, people.map { it.id })
            nav.backFrom(here); app.notice = "Added ${people.joinToString { it.name }}."
        }
    }
    fun save() {
        val people = others.map { it.id }.filter { it in chosen }
        if (with == "chosen" && people.isEmpty()) { error = Say("Choose at least one person, or Just me."); return }
        ask {
            sent = true
            val heard = app.share(id, if (with != "chosen") JsonPrimitive(with) else if (other) JsonArray(people.map { JsonPrimitive(it) }) else null, if (with == "chosen" && (flipped || !other)) lets else null) // unchanged people are not sent: someone may have added one since
            nav.backFrom(here); app.notice = if (heard) "Saved. Shared with: ${SHARED.getValue(app.store.view.value.lists[id]?.shared ?: "me")[0]}." else "Saved." // as the server has it: a chosen person may be gone by now
        }
    }
    val unsaved = if (sent) "Leave now? The change may already be saved. The end of the list shows who sees it." else if (changed) "Leave without saving? Who sees this list stays as it was." else "" // read here, not in the effect, so that each letter typed counts
    SideEffect { nav.unsaved = unsaved }
    Page("Shared with", onBack = nav::askBack, error = error, changes = listOf(s == null, error), buttons = if (s?.canChange == false && adds.isNullOrEmpty()) null else ({
        OtherButton("Cancel", nav::askBack)
        if (adds != null) MainButton(if (busy) "Adding…" else "Add", ::add) else if (s != null) MainButton(if (busy) "Saving…" else "Save", ::save) else MainButton(if (error.text.isEmpty()) "Loading…" else "Try again", ::load)
    })) {
        Words(list.name, bold = true)
        HorizontalLine()
        if (s == null) { if (error.text.isEmpty()) Words("Loading…"); return@Page }
        val invites = view.meta.me?.invites == true
        @Composable fun Choice(on: Boolean, name: String, about: String? = null, set: (Boolean) -> Unit) {
            Row(Modifier.fillMaxWidth().toggleable(on, role = Role.Checkbox) { if (!busy) set(it) }.lineBelow().heightIn(min = rowHeight()).padding(start = SIDE + 32.dp, end = SIDE), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                TriStateCheckboxMMD(ToggleableState(on), onClick = null)
                if (about != null) TwoLines(name, about, Modifier.weight(1f))
                else TextMMD(name, Modifier.weight(1f), fontSize = 18.sp, lineHeight = ROW_LINE_HEIGHT, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
        @Composable fun Person(p: Sees) = Choice(p.id in chosen, p.name) { chosen = if (it) chosen + p.id else chosen - p.id }
        @Composable fun Invite() { if (invites) BigRow("Invite someone") { if (!busy) { inviting = true; nav.open("invite") } } }
        if (!s.canChange) {
            Words("${s.maker} made this list. " + if (adds != null) "You can add people to it, but not take anyone off." else "You can’t change who sees it.")
            Words("These people see it:")
            for (p in s.people) Words(p.name, bold = true)
            if (adds == null) return@Page
            HorizontalLine()
            Words(if (adds.isEmpty()) "Everyone who uses InkLists is on this list." else "Add people:")
            for (p in adds) Person(p)
            Invite()
            return@Page
        }
        if (others.isEmpty()) Words("Nobody else has been invited yet." + if (invites) "" else " Ask the person who runs your family’s InkLists to invite them.")
        for ((value, words) in SHARED) if (others.isNotEmpty() || value != "chosen") {
            Row(Modifier.fillMaxWidth().selectable(with == value, role = Role.RadioButton) { if (!busy) with = value }.lineBelow().heightIn(min = rowHeight()).padding(horizontal = SIDE), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                RadioButtonMMD(with == value, onClick = null)
                TwoLines(words[0], words[1], Modifier.weight(1f))
            }
        }
        // Last, so that they come and go without moving anything.
        if (with == "chosen") {
            for (p in others) Person(p)
            Choice(lets, "They can add people too", "They can’t take anyone off.") { lets = it }
        }
        Invite()
    }
}

@Composable
fun RemovedPage(app: InkLists, view: View, nav: Nav, id: String) {
    val rows = remember(view) { val since = System.currentTimeMillis() - KEEP_REMOVED_MS; view.items.values.filter { it.list == id && it.deleted && (it.deletedAt ?: 0) > since }.sortedByDescending { it.deletedAt } }
    Page("Removed items", onBack = nav::back, scroll = false) {
        Box(Modifier.fillMaxWidth().lineBelow().heightIn(min = rowHeight()), Alignment.CenterStart) { Words(if (rows.isEmpty()) "Nothing was removed in the last 30 days." else "Kept for 30 days.") }
        Rows(listOf(rows.map { it.id }, app.problem.isEmpty(), app.notice)) {
            items(rows) { i ->
                Row(Modifier.fillMaxWidth().lineBelow().height(rowHeight()), verticalAlignment = Alignment.CenterVertically) {
                    TextMMD(i.text, Modifier.weight(1f).padding(start = SIDE), fontSize = 18.sp, lineHeight = ROW_LINE_HEIGHT, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Press("Restore", "Restore ${i.text}") { app.edit(null, listOf(item(i.id, "deleted", false)), "Restored “${i.text.take(40)}”." + if (i.done) " It is under Completed." else "") }
                }
            }
        }
        Status(app, view)
    }
}

// ---- Settings ----
@Composable
fun SettingsPage(app: InkLists, view: View, nav: Nav) = Page("Settings", onBack = nav::back) {
    Words("Signed in as ${view.meta.me?.name}.", bold = true)
    Words(view.meta.server.substringAfter("://"))
    HorizontalLine()
    if (view.meta.me?.invites == true) BigRow("Invite someone", about = "Give a new person a link to join.") { nav.open("invite") }
    BigRow("Sign out of this phone") { nav.open("signout") }
    Words("To sign out a lost phone, open InkLists in a web browser on a computer or another phone.")
    Words("Version ${BuildConfig.VERSION_NAME}")
    Status(app, view)
}

/** Someone new joins with a link, which this person sends them. Only the server can make it, so this needs a signal. */
@Composable
fun InviteSomeonePage(app: InkLists, view: View, nav: Nav) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var name by rememberSaveable { mutableStateOf("") }
    var link by rememberSaveable { mutableStateOf("") }
    var error by remember { mutableStateOf(Say()) }
    var taken by remember { mutableStateOf(false) }
    var said by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    BackHandler(busy) {} // the link comes only once
    val admin = view.meta.me?.isAdmin == true
    fun go() {
        if (busy || link.isNotEmpty()) return
        taken = false; error = Say(if (tidy(name).isEmpty()) "Type a username for them." else wrong(name, MAX_USERNAME) ?: "")
        if (error.text.isNotEmpty()) return
        busy = true
        scope.launch {
            try { app.invite(tidy(name)).let { name = it.name; link = it.invite.link } } catch (e: Refused) { error = Say(e.message); taken = e.error == "name_taken" }
            busy = false
        }
    }
    fun back() { if (!busy) nav.askBack() }
    val unsaved = if (link.isEmpty() && tidy(name).isNotEmpty()) TYPED else ""
    SideEffect { nav.unsaved = unsaved }
    if (link.isEmpty()) return Page("Invite someone", onBack = ::back, error = error, buttons = { OtherButton("Cancel", ::back); MainButton(if (busy) "One moment…" else "Invite", ::go) }) {
        Box("Username for someone new", name, { if (!busy) name = it }, focus = true, showLabel = error.text.isEmpty(), correct = false, capitals = KeyboardCapitalization.Words, onDone = ::go) // little room beside a message
        Words(if (taken && admin) "If they lost their link, make a new one in the web app." else "They sign in with this username.", small = true)
    }
    fun share() = try { context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link), null)) } catch (_: ActivityNotFoundException) { said = "No app on this phone can share it. Copy the link instead." }
    fun copy() { context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Invite", link)); said = "Copied." }
    Page("Invite for $name", onBack = nav::back, changes = link, buttons = { OtherButton("Copy link", ::copy); MainButton("Share link", ::share) }) {
        Notice(said)
        Words("Send this link to them only. It works once, for 7 days.", bold = true)
        Words(link)
        if (!admin) Words("If you lose it, invite the same username again for a new link. This one then stops working.")
        Words("$name will see lists shared with everyone. To share others, open a list, then List settings, Shared with.")
    }
}

@Composable
private fun HorizontalLine() = Spacer(Modifier.fillMaxWidth().height(4.dp).lineBelow())

@Composable
fun SignOutPage(app: InkLists, view: View, nav: Nav) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf(Say()) }
    var losing by remember { mutableIntStateOf(0) }
    var asked by remember { mutableStateOf(false) }
    BackHandler(busy) {}
    fun go() {
        if (busy) return
        busy = true; error = Say(); app.notice = ""
        scope.launch {
            val unsent = app.sendBeforeLeaving()
            val told = app.notice.isNotEmpty() // sending brought bad news: let them read it first
            if (unsent <= losing && !told) error = Say(app.signOut(unsent, anyway = asked) ?: "")
            if (unsent > losing || told || error.text.isNotEmpty()) asked = true
            losing = unsent
            busy = false
        }
    }
    val n = losing
    Page("Sign out", onBack = { if (!busy) nav.back() }, error = error, changes = asked to losing, buttons = { OtherButton("Cancel") { if (!busy) nav.back() }; MainButton(if (busy) "One moment…" else if (asked) "Sign out now" else "Sign out", ::go) }) {
        Notice(app.notice)
        Words("The lists are taken off this phone. They stay on the server and on everyone's other devices.")
        if (asked && n > 0) Words("${changes(n)} made on this phone could not be sent. Signing out now loses ${if (n == 1) "it" else "them"}.", bold = true)
        if (asked) Words("If InkLists cannot be reached, it still counts this phone as signed in. Sign it out later in the web app.", bold = true)
    }
}

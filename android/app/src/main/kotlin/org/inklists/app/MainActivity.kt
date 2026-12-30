package org.inklists.app

import android.os.Bundle
import android.os.SystemClock
import android.view.ViewTreeObserver
import android.view.WindowInsets
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.LocalOverscrollConfiguration
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.platform.LocalView
import com.mudita.mmd.ThemeMMD
import org.inklists.core.ListRow
import org.inklists.core.View
import org.inklists.core.newId

class MainActivity : ComponentActivity() {
    private val app get() = application as InkLists

    @OptIn(ExperimentalFoundationApi::class)
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setContent { ThemeMMD { CompositionLocalProvider(LocalOverscrollConfiguration provides null) { Screens(app) } } }
    }
    override fun onStart() { super.onStart(); app.shown() }
    override fun onStop() { app.hidden(); super.onStop() }
}

/**
 * Where the person is: a stack of pages like "list/<id>". Every menu and question is a page, so nothing pops up or fades.
 * Each visit to a page has its own mark after an "@", so that what one visit was waiting for never happens to the next.
 */
class Nav(private val app: InkLists, private val visits: MutableState<List<String>>, private val left: (String) -> Unit) {
    val here get() = visits.value.last()
    val page get() = here.substringBeforeLast('@')
    val canGoBack get() = visits.value.size > 1
    private fun visit(page: String) = "$page@${newId()}"
    /** What to ask before leaving this page now, or nothing. The page says so while it is open. */
    var unsaved by mutableStateOf("")
    /** The person is being asked whether to leave all the same. */
    var asking by mutableStateOf(false); private set
    /** Back as the person presses it. While being asked, it means stay. */
    fun askBack() { if (asking) asking = false else if (unsaved.isNotEmpty()) asking = true else back() }
    private fun leave() { unsaved = ""; asking = false; app.saves.remove(here); left(here); visits.value = visits.value.dropLast(1) }
    fun open(page: String) {
        app.notice = ""
        visits.value += visit(page)
        if (page.startsWith("list/")) app.sync()
    }
    fun back() {
        app.notice = ""
        if (page.startsWith("list/")) app.looked(page.substringAfter('/'))
        if (canGoBack) leave()
    }
    /** Leave [visit], and [pages] - 1 before it, once its edit is saved. Does nothing if the person has already left. */
    fun backFrom(visit: String, pages: Int = 1) { if (here == visit) repeat(pages) { back() } }
    fun homeFrom(visit: String) { if (here == visit) while (canGoBack) back() }
    /** Close the pages of [lists], which are no longer here, and whatever was opened from them. Returns the list whose page was open. */
    fun close(lists: List<ListRow>): ListRow? {
        fun of(visit: String) = lists.firstOrNull { it.id == visit.substringBeforeLast('@').substringAfter('/') }
        val first = visits.value.indexOfFirst { of(it) != null }
        if (first < 1) return null
        val list = of(visits.value[first])
        while (visits.value.size > first) leave()
        return list
    }
    /** Swap this page for another, as when a new list has been named. */
    fun replace(visit: String, page: String) { if (here == visit) { leave(); visits.value += visit(page) } }
}

/** Whether this visit's edit is still being saved. Once it is safe, [then] happens, also if Android started the screen again meanwhile. */
@Composable
fun saving(app: InkLists, visit: String, then: (Saving) -> Unit): Boolean {
    val s = app.saves[visit]
    LaunchedEffect(s) { if (s?.done != null) { app.saves.remove(visit); if (s.done) then(s) } }
    return s != null
}
/** The page is about to close: letters typed now would go with it, so the box takes none. */
fun closing(app: InkLists, visit: String) = app.saves[visit]?.leave == true

@Composable
private fun Screens(app: InkLists) {
    when (app.ready) {
        null -> return // a moment of white while the lists are read
        false -> return Page("InkLists") { Words("This phone could not open its saved lists. Free some space, then close InkLists and open it again.") }
        true -> {}
    }
    val view by app.store.view.collectAsState()
    // Saved from a damaged file that no longer says whose they are: read them before anyone signs in.
    if (view.meta.me == null && view.lost.isNotEmpty()) return LostPage(app, view)
    if (!view.meta.signedIn) return Welcome(app, view)
    // Keyed by person, so a page Android kept for one person never opens for the next.
    key(view.meta.me?.id) { SignedIn(app, view) }
}

/**
 * Whether a Back is the second of a double press meant to close the keyboard: it must not throw away what was typed.
 * The keyboard takes the first press; one that comes here while it is still up, or has only just gone, is the second.
 */
@Composable
private fun strayBack(): () -> Boolean {
    val window = LocalView.current
    val keys = remember(window) { object : ViewTreeObserver.OnGlobalLayoutListener {
        var up = false; var changed = 0L; var held = false
        override fun onGlobalLayout() {
            val now = window.rootWindowInsets?.isVisible(WindowInsets.Type.ime()) == true
            if (now != up) { up = now; held = false; if (!now) changed = SystemClock.uptimeMillis() }
        }
        fun stray(): Boolean {
            onGlobalLayout()
            val now = SystemClock.uptimeMillis()
            if (now < changed + STRAY_MS) return true
            if (!up || held) return false // only once, so nobody is ever stuck
            held = true; changed = now; return true
        }
    } }
    DisposableEffect(keys) { window.viewTreeObserver.addOnGlobalLayoutListener(keys); onDispose { window.viewTreeObserver.removeOnGlobalLayoutListener(keys) } }
    return keys::stray
}

@Composable
private fun SignedIn(app: InkLists, view: View) {
    val visits = rememberSaveable { mutableStateOf(listOf("lists@")) }
    // Pages further back keep their place, such as how far a list was scrolled. A page that was left is forgotten.
    val kept = rememberSaveableStateHolder()
    val nav = remember { Nav(app, visits, kept::removeState) }
    val stray = strayBack()
    LaunchedEffect(app.unshared) {
        if (app.unshared.isEmpty()) return@LaunchedEffect
        nav.close(app.unshared.filter { it.id !in app.store.view.value.lists })?.let { app.notice = "“${it.name}” is no longer shared with you." }
        app.unshared = emptyList()
    }
    if (view.lost.isNotEmpty()) return LostPage(app, view) // first, whatever page this is; Back leaves the app and it is still there
    BackHandler(nav.canGoBack) { if (!stray()) nav.askBack() }
    // The page keeps what was typed or chosen meanwhile.
    if (nav.asking) return Page("Leave this page?", onBack = nav::askBack, buttons = { OtherButton("Leave", nav::back); MainButton("Stay", nav::askBack) }) { Words(nav.unsaved) }
    val id = nav.page.substringAfter('/')
    kept.SaveableStateProvider(nav.here) {
        when (nav.page.substringBefore('/')) {
            "lists" -> ListsPage(app, view, nav, archived = false)
            "archived" -> ListsPage(app, view, nav, archived = true)
            "newlist" -> NewListPage(app, nav)
            "settings" -> SettingsPage(app, view, nav)
            "invite" -> InviteSomeonePage(app, view, nav)
            "signout" -> SignOutPage(app, view, nav)
            "list" -> ListPage(app, view, nav, id)
            "add" -> AddPage(app, view, nav, id)
            "item" -> ItemPage(app, view, nav, id)
            "options" -> OptionsPage(app, view, nav, id)
            "sharing" -> SharingPage(app, view, nav, id)
            "rename" -> RenamePage(app, view, nav, id)
            "removed" -> RemovedPage(app, view, nav, id)
        }
    }
}

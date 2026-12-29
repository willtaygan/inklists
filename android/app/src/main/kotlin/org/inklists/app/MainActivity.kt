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
import org.inklists.core.View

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

/** Where the person is: a stack of pages like "list/<id>". Every menu and question is a page, so nothing pops up or fades. */
class Nav(private val app: InkLists, private val pages: MutableState<List<String>>, private val left: (String) -> Unit) {
    val page get() = pages.value.last()
    val canGoBack get() = pages.value.size > 1
    fun open(page: String) {
        app.notice = ""
        pages.value += page
        if (page.startsWith("list/")) app.sync()
    }
    fun back() {
        app.notice = ""
        if (page.startsWith("list/")) app.looked(page.substringAfter('/'))
        if (canGoBack) { left(page); pages.value = pages.value.dropLast(1) }
    }
    /** Leave [from] once its edit is saved. Does nothing if the person has already left, or pressed twice. */
    fun backFrom(from: String) { if (page == from) back() }
    /** Swap this page for another, as when a new list has been named. */
    fun replace(from: String, page: String) { if (this.page == from) { left(from); pages.value = pages.value.dropLast(1) + page } }
    fun home() { while (canGoBack) back() }
}

@Composable
private fun Screens(app: InkLists) {
    when (app.ready) {
        null -> return // a moment of white while the lists are read
        false -> return Page("InkLists") { Words("This phone could not open its saved lists. Free some space, then close InkLists and open it again.") }
        true -> {}
    }
    val view by app.store.view.collectAsState()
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
    val pages = rememberSaveable { mutableStateOf(listOf("lists")) }
    // Pages further back keep their place, such as how far a list was scrolled. A page that was left is forgotten.
    val kept = rememberSaveableStateHolder()
    val nav = remember { Nav(app, pages, kept::removeState) }
    val stray = strayBack()
    BackHandler(nav.canGoBack) { if (!stray()) nav.back() }
    val id = nav.page.substringAfter('/')
    kept.SaveableStateProvider(nav.page) {
        when (nav.page.substringBefore('/')) {
            "lists" -> ListsPage(app, view, nav, archived = false)
            "archived" -> ListsPage(app, view, nav, archived = true)
            "newlist" -> NewListPage(app, nav)
            "settings" -> SettingsPage(app, view, nav)
            "signout" -> SignOutPage(app, view, nav)
            "list" -> ListPage(app, view, nav, id)
            "add" -> AddPage(app, view, nav, id)
            "item" -> ItemPage(app, view, nav, id)
            "options" -> OptionsPage(app, view, nav, id)
            "rename" -> RenamePage(app, view, nav, id)
            "removed" -> RemovedPage(app, view, nav, id)
        }
    }
}

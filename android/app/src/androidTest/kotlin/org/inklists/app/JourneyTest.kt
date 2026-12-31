package org.inklists.app

import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import android.graphics.Bitmap
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import org.inklists.core.Change
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * One person's use of the app, in steps. android/test-phone.mjs runs each step in a fresh start of the app, in order,
 * and in between plays the other people, switches the phone's signal off and on, and checks what reached the server.
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class JourneyTest {
    init { androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().setInTouchMode(true) } // a key pressed by adb makes Android think a real keyboard is in use, and open boxes by itself
    @get:Rule val phone = createAndroidComposeRule<MainActivity>()
    private val args = InstrumentationRegistry.getArguments()
    private val server get() = args.getString("server")!!

    private fun see(text: String) = phone.waitUntilAtLeastOneExists(hasText(text, substring = true), 20_000)
    private fun gone(text: String) = phone.waitUntilDoesNotExist(hasText(text, substring = true), 20_000)
    private fun press(text: String) {
        val button = hasText(text) and hasClickAction()
        try { phone.waitUntilAtLeastOneExists(button, 20_000); settle(); phone.onNode(button).performClick() } catch (e: Throwable) {
            throw AssertionError("No $text. On screen: " + phone.onAllNodes(hasText("", substring = true)).fetchSemanticsNodes().map { it.config.getOrNull(androidx.compose.ui.semantics.SemanticsProperties.Text) }, e)
        }
    }
    /** The app ignores taps just after things moved, and the keyboard, which is another program, moves them too. */
    private fun settle() {
        var before = -1; var still = 0
        while (still < 7) { phone.waitForIdle(); val now = phone.activity.window.decorView.rootWindowInsets.getInsets(android.view.WindowInsets.Type.ime()).bottom; if (now == before) still++ else still = 0; before = now; Thread.sleep(100) }
    }
    private fun type(box: String, text: String) { phone.onNode(hasContentDescription(box) and hasSetTextAction()).performTextReplacement(text) }
    private fun box(item: String) = phone.onNode(isToggleable() and hasText(item))
    private fun tick(item: String) { settle(); box(item).performClick() }
    private fun ticked(item: String, on: Boolean) = phone.waitUntil(20_000) { phone.onAllNodes(isToggleable() and hasText(item) and (if (on) isOn() else isOff())).fetchSemanticsNodes().size == 1 }
    /** Completed and hidden: it has left the page, and the count and Undo are there. */
    private fun hidden(item: String, count: Int) { gone(item); see("Completed ($count)"); see("Undo") }
    private fun top(text: String) = phone.onNode(hasText(text)).fetchSemanticsNode().boundsInRoot.top
    /** The list page, and no other, has a pencil or says that it is empty, above its Add. */
    private fun onList() = phone.waitUntil(20_000) { phone.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isEmpty() && phone.onAllNodes(hasText("Refresh") or hasText("Loading…")).fetchSemanticsNodes().isNotEmpty() }
    /** The row at the end of a list, reached with the arrow a finger would use. */
    private fun listSettings() {
        settle(); repeat(20) { if (phone.onAllNodes(hasText("List settings") and hasClickAction()).fetchSemanticsNodes().isEmpty()) { phone.onRoot().performTouchInput { swipeUp(startY = 500f, endY = 150f) }; settle() } }
        press("List settings"); see("Rename list")
    }
    private fun back() { settle(); phone.onNodeWithContentDescription("Back").performClick() }
    private fun pencil(item: String) { settle(); phone.onNodeWithContentDescription("Edit $item", substring = true).performClick() }
    private fun sent() = phone.waitUntil(20_000) { (phone.activity.application as InkLists).store.view.value.waiting == 0 }
    private fun waiting() = (phone.activity.application as InkLists).store.view.value.waiting
    private fun shot(name: String) {
        phone.waitForIdle(); Thread.sleep(900) // the keyboard is another program
        val f = File(phone.activity.filesDir, "$name.png")
        f.outputStream().use { InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
    private fun signIn(password: String) { type("Server address", server); type("Username", "A"); type("Password", password); press("Sign in") }
    private fun addItems(vararg items: String) { press("Add"); for (i in items) { type("Item", i); press("Add"); see("Added: $i") }; press("Done"); onList() }

    @Test fun step1_signInAddTickUndoClear() {
        see("Server address"); shot("01-sign-in")
        phone.onNodeWithText("New here", substring = true).assertIsDisplayed(); phone.onNodeWithContentDescription("Scroll down").assertDoesNotExist() // it all fits
        type("Server address", "http://lists.example.com"); type("Username", "A"); type("Password", "x"); press("Sign in"); see("must start with https://")
        press("Use invite"); press("Back"); see("lists.example.com")
        type("Password", ""); press("Sign in"); see("Type your username"); press("Sign in"); phone.onNodeWithText("Type your username", substring = true).assertIsDisplayed()
        signIn("wrong"); see("That username and password do not match"); phone.onNodeWithText("do not match", substring = true).assertIsDisplayed(); shot("16-wrong-password")
        signIn("A-password"); see("No lists yet")
        press("New list"); type("Name of the list", "Groceries"); press("Make list"); see("Nothing on this list yet")
        // Private at first, and shared at once, before the server can have heard of it by itself.
        see("Only you can see this list."); shot("25-only-you"); press("Share"); see("Nobody else sees this list."); phone.onNode(hasText("Just me") and hasClickAction()).assertIsSelected(); phone.onNode(isToggleable()).assertDoesNotExist()
        press("Chosen people"); press("Save"); see("Choose at least one person, or Just me."); tick("B"); shot("26-shared-with")
        // Leaving asks first, with either Back, and staying keeps the choice.
        back(); see("Leave without saving? Who sees this list stays as it was."); shot("29-leave"); press("Stay"); box("B").assertIsOn(); press("Cancel"); see("Leave without saving?"); back(); box("B").assertIsOn(); press("Save"); see("Saved. Shared with: Chosen people."); onList(); phone.onNodeWithText("Only you", substring = true).assertDoesNotExist(); see("Shared with chosen people")
        press("Add"); type("Item", "Eggs"); press("Add"); see("Added: Eggs"); shot("03-add"); type("Item", "Milk"); press("Add"); see("Added: Milk"); type("Item", "Bread"); press("Done"); onList()
        see("Bread")
        // Completed items are hidden at first, and Undo is there at once.
        phone.onNodeWithText("Completed", substring = true).assertDoesNotExist()
        tick("Milk"); hidden("Milk", 1); phone.onNodeWithText("Clear completed").assertDoesNotExist(); press("Undo"); ticked("Milk", false); phone.onNodeWithText("Undo").assertDoesNotExist()
        gone("Completed ("); tick("Milk"); hidden("Milk", 1)
        val before = top("Completed (1)"); settle(); val show = phone.onNodeWithText("Show").fetchSemanticsNode().boundsInRoot.center
        phone.onRoot().performTouchInput { click(show) }; see("Hide"); phone.onRoot().performTouchInput { click(show) }; Thread.sleep(300) // a double tap opens it, and does not close it again
        ticked("Milk", true); assertEquals("opening it moves nothing", before, top("Completed (1)")); phone.onNodeWithContentDescription("Hide completed").assertIsDisplayed()
        phone.onNode(isToggleable() and hasText("Milk") and hasStateDescription("Completed")).assertIsDisplayed()
        assertTrue("after the items it removes", top("Clear completed") > top("Milk"))
        press("Clear completed"); gone("Milk"); gone("Completed ("); see("Cleared 1 item. For 30 days, List settings can restore it."); shot("23-cleared"); press("Undo"); ticked("Milk", true); sent()
        press("Clear completed"); gone("Milk"); sent()
        tick("Eggs"); ticked("Eggs", true); box("Bread").assertIsDisplayed(); press("Hide"); hidden("Eggs", 1); press("Undo"); ticked("Eggs", false); sent()
        addItems("Mistake"); see("Mistake"); press("Undo"); see("Removed “Mistake”."); box("Mistake").assertDoesNotExist(); sent()
        tick("Bread"); hidden("Bread", 1); shot("20-completed-hidden")
        tick("Eggs"); hidden("Eggs", 2); see("Everything here is completed."); shot("21-all-completed"); press("Undo"); ticked("Eggs", false); gone("Everything"); sent()
    }

    @Test fun step2_newLabels() {
        press("Groceries"); see("Oat bran"); see("New"); phone.onNodeWithText("Bread").assertDoesNotExist(); press("Show"); ticked("Bread", true); shot("02-list")
        // The words tick, the pencil edits.
        settle(); phone.onNodeWithText("Oat bran", useUnmergedTree = true).performClick(); ticked("Oat bran", true); see("Completed (2)"); phone.onNodeWithText("Edit item").assertDoesNotExist()
        press("Undo"); ticked("Oat bran", false)
        pencil("Oat bran"); see("Edit item"); shot("04-edit"); back(); see("New"); ticked("Oat bran", false)
        back(); see("New list"); press("Groceries"); see("Oat bran"); phone.onNodeWithText("New").assertDoesNotExist()
        listSettings(); press("Restore removed items"); see("Milk"); shot("06-removed"); settle(); phone.onNodeWithContentDescription("Restore Milk").performClick(); see("Restored “Milk”. It is under Completed.")
        back(); see("Archive list"); back(); see("Milk"); sent()
        back(); shot("07-lists")
    }
    private fun signal(on: Boolean) = listOf("wifi", "data").forEach { InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand("svc $it ${if (on) "enable" else "disable"}").let { r -> android.os.ParcelFileDescriptor.AutoCloseInputStream(r).readBytes() } }
    /** Somebody else's list: who sees it, and nothing to press. Then change our own to everyone. */
    @Test fun step2a_sharing() {
        press("Library books"); see("Shared with everyone"); listSettings(); see("Puts this list away for everyone who sees it. Nothing is deleted."); press("Shared with"); see("B made this list. You can’t change who sees it."); phone.onNodeWithText("Save").assertDoesNotExist(); shot("27-shared-by-another"); back(); see("Archive list"); back(); onList(); back()
        press("Groceries"); listSettings(); see("Chosen people"); shot("05-options"); press("Shared with"); see("Only the people you choose."); box("B").assertIsOn(); box("C").assertIsOff()
        back(); see("Archive list"); press("Shared with"); see("Only the people you choose."); box("B").assertIsOn() // nothing changed, nothing asked
        press("Everyone"); phone.onNode(isToggleable()).assertDoesNotExist()
        settle(); val taps = listOf("Save", "Just me").map { phone.onNode(hasText(it) and hasClickAction()).fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsActions.OnClick].action!! }
        phone.runOnUiThread { taps.forEach { it() } }; see("Saved. Shared with: Everyone.") // a choice changed while it is being saved
        see("Archive list"); phone.onNodeWithText("Chosen people").assertDoesNotExist()
        // Left while it is being saved: it is saved all the same, and this phone hears of it.
        val app = phone.activity.application as InkLists; val groceries = app.store.view.value.lists.values.first { it.name == "Groceries" }.id
        phone.runOnUiThread { val page = kotlinx.coroutines.MainScope(); page.launch(kotlinx.coroutines.Dispatchers.Main.immediate) { app.share(groceries, kotlinx.serialization.json.JsonPrimitive("me")) }; page.cancel() }
        see("Just me"); phone.runOnUiThread { kotlinx.coroutines.MainScope().launch { app.share(groceries, kotlinx.serialization.json.JsonPrimitive("everyone")) } }; see("Everyone")
        // Without an answer nobody knows whether it was saved, so leaving does not claim that nothing changed.
        press("Shared with"); see("Also people who join later."); press("Just me"); signal(false); press("Save"); see("There is no connection"); back(); see("Leave now? The change may already be saved."); press("Leave"); see("Archive list")
        back(); see("Offline. Showing what this phone last saw."); signal(true); Thread.sleep(3000)
    }
    /** Sharing with everyone takes 9 seconds to arrive here, and after sharing with chosen people the next sync fails, the second time because the phone was signed out: see test-phone.mjs. */
    @Test fun step2c_slowSharing() {
        // A first Save still on its way, left with Back and Stay, and then another choice: the last one is what counts.
        press("Groceries"); listSettings(); press("Shared with"); see("Also people who join later."); press("Just me"); press("Save"); see("Saved. Shared with: Just me.")
        press("Shared with"); see("Also people who join later."); press("Everyone"); press("Save"); back(); see("Leave now?"); press("Stay"); press("Just me"); press("Save"); see("Saved. Shared with: Just me.")
        Thread.sleep(9000); press("Shared with"); see("Also people who join later."); phone.onNode(hasText("Just me") and hasClickAction()).assertIsSelected()
        // Saved, but this phone could not hear who sees it now: it does not name the old choice.
        press("Chosen people"); tick("B"); press("Save"); see("Saved."); phone.onNodeWithText("Saved. Shared with", substring = true).assertDoesNotExist()
        press("Shared with"); see("Also people who join later."); box("B").assertIsOn()
        // Saved, and then signed out: that is what it says.
        tick("C"); press("Save"); see("You were signed out of InkLists."); Thread.sleep(500); see("You were signed out of InkLists."); phone.onNodeWithText("Saved", substring = true).assertDoesNotExist()
        signIn("A-password"); press("Groceries"); listSettings(); press("Shared with"); see("Also people who join later."); box("C").assertIsOn(); press("Everyone"); press("Save"); see("Saved. Shared with: Everyone.")
    }
    /** Invite someone new, from Settings and from Shared with. The link is read back from where Copy put it, and has to work. */
    @Test fun step2d_inviteSomeone() {
        val app = phone.activity.application as InkLists; val label = "Username for someone new"
        fun copied(): String { press("Copy link"); see("Copied."); var link = ""; phone.runOnUiThread { link = phone.activity.getSystemService(android.content.ClipboardManager::class.java).primaryClip!!.getItemAt(0).text.toString() }; return link }
        fun below(row: String) { settle(); phone.onNode(hasText(row) and hasClickAction()).performScrollTo(); press(row) } // past the people
        fun whose(link: String) = kotlinx.coroutines.runBlocking { app.checkInvite(link).second }
        phone.onNode(hasText("Groceries") and hasContentDescription("2 left") and hasText("Groceries")).assertIsDisplayed() // just the number, read aloud with its word
        press("Settings"); press("Invite someone"); press("Invite"); see("Type a username for them."); type(label, "b"); press("Invite"); see("Someone already has that username."); see("If they lost their link, make a new one in the web app."); shot("32-invite-someone")
        type(label, "Gus"); back(); see("What you typed will be lost."); press("Stay"); press("Invite"); see("Invite for Gus"); see("It works once, for 7 days."); shot("33-invite-link")
        assertEquals("Gus", whose(copied())); back(); see("Sign out of this phone"); back()
        // On the way from Shared with: the new person is there, and a choice not saved yet is kept.
        press("Groceries"); listSettings(); press("Shared with"); see("Also people who join later."); press("Chosen people"); tick("C"); below("Invite someone"); see("They sign in with this username."); type(label, "Hal"); press("Invite"); see("Invite for Hal")
        back(); see("Hal"); box("B").assertIsOn(); box("C").assertIsOff(); box("Hal").assertIsOff(); shot("34-invited-from-sharing")
        below("Invite someone"); see("They sign in with this username."); signal(false); type(label, "Ida"); press("Invite"); see("There is no connection."); signal(true); Thread.sleep(3000); back(); press("Leave"); see("Hal"); back(); press("Leave"); see("Archive list")
    }
    /** B's list, to which B lets others add people: C is added. Then our own list gets that switch. */
    @Test fun step2e_othersAddPeople() {
        press("Library books"); listSettings(); press("Shared with"); see("B made this list. You can add people to it, but not take anyone off."); see("Add people:"); shot("35-add-people")
        press("Add"); see("Choose at least one person."); tick("C"); back(); see("Leave without saving?"); press("Stay"); press("Add"); see("Added C.")
        press("Shared with"); see("These people see it:"); phone.onNode(hasText("C") and isToggleable()).assertDoesNotExist(); see("C"); back(); see("Archive list"); back(); onList(); back()
        val lets = hasText("They can add people too", substring = true) and isToggleable()
        press("Groceries"); listSettings(); press("Shared with"); see("Also people who join later."); phone.onNode(lets).assertDoesNotExist(); press("Chosen people"); tick("C")
        settle(); phone.onNode(lets).performScrollTo().assertIsOff().performClick(); settle(); phone.onNode(lets).assertIsOn(); shot("36-others-add"); press("Save"); see("Saved. Shared with: Chosen people.")
        press("Shared with"); see("Also people who join later."); settle(); phone.onNode(lets).performScrollTo().assertIsOn()
        // C is added by someone while this page has only its switch changed and the invite page is open: C stays.
        phone.onNode(lets).performClick(); settle(); phone.onNode(hasText("Invite someone") and hasClickAction()).performScrollTo(); press("Invite someone"); see("They sign in with this username.")
        val app = phone.activity.application as InkLists; val groceries = app.store.view.value.lists.values.first { it.name == "Groceries" }.id
        kotlinx.coroutines.runBlocking { app.addPeople(groceries, app.sharing(groceries).people.filter { it.name == "C" }.map { it.id }) }
        back(); see("Chosen people"); settle(); phone.onNode(lets).performScrollTo().assertIsOff(); settle(); box("C").performScrollTo().assertIsOn(); press("Save"); see("Saved. Shared with: Chosen people.")
        press("Shared with"); see("Also people who join later."); settle(); box("C").performScrollTo().assertIsOn()
        // The switch is changed on another device: saving this page as it was leaves that alone.
        kotlinx.coroutines.runBlocking { app.share(groceries, null, true) }; press("Save"); see("Saved. Shared with: Chosen people.")
        press("Shared with"); see("Also people who join later."); settle(); phone.onNode(lets).performScrollTo().assertIsOn()
        settle(); phone.onNode(hasText("Everyone") and hasClickAction()).performScrollTo(); press("Everyone"); press("Save"); see("Saved. Shared with: Everyone.")
    }
    /** The everyday jobs from start to finish, pressing only words that are on the page. */
    @Test fun step2b_jobs() {
        see("Empty"); phone.onNodeWithText("Archived lists").assertDoesNotExist()
        press("New list"); type("Name of the list", "Picnic"); press("Make list"); see("Nothing on this list yet"); see("List settings")
        // Typed text is not dropped without asking; an empty or unchanged box is.
        press("Add"); type("Item", "Forks"); settle(); back(); see("Leave without saving? What you typed will be lost."); shot("30-leave-typed"); press("Stay"); typed("Forks").assertExists()
        back(); press("Leave"); onList(); phone.onNodeWithText("Forks").assertDoesNotExist(); press("Add"); back(); onList()
        addItems("Plates", "Cups"); tick("Plates"); press("Hide"); gone("Plates")
        // A double tap on the last item: List settings comes up to where it was, and is not opened.
        settle(); val last = box("Cups").fetchSemanticsNode().boundsInRoot.center; phone.onRoot().performTouchInput { click(last) }; gone("Cups"); phone.onRoot().performTouchInput { click(last) }; Thread.sleep(400); onList()
        back(); see("All done")
        press("Picnic"); listSettings(); press("Rename list"); type("Name of the list", "Beach picnic"); press("Save"); see("Completed (2)"); see("Beach picnic")
        listSettings(); press("Archive list"); see("New list"); see("“Beach picnic” is now under Archived lists."); shot("24-archived"); phone.onNode(hasText("Beach picnic") and hasClickAction()).assertDoesNotExist()
        press("Archived lists"); press("Beach picnic"); see("This list is archived."); shot("31-archived-list"); back(); see("Archived lists"); press("Beach picnic")
        press("Bring back"); see("“Beach picnic” is back among your lists."); gone("This list is archived."); back(); see("No archived lists."); back(); see("New list")
        press("Beach picnic"); listSettings(); press("Archive list"); see("New list"); press("Archived lists"); press("Beach picnic"); listSettings(); see("Puts it among your lists again."); press("Bring back from archive"); see("“Beach picnic” is back among your lists."); onList(); back(); back()
        press("Beach picnic"); onList(); press("Show"); ticked("Cups", true); back(); phone.onNodeWithText("Archived lists").assertDoesNotExist(); sent()
        // Archived by someone else, just as a finger comes down: the button that brings it back is suddenly there, and must not be pressed.
        val app = phone.activity.application as InkLists; fun beach() = app.store.view.value.lists.values.first { it.name == "Beach picnic" }
        fun archivedUnder(spot: androidx.compose.ui.geometry.Offset) {
            phone.runOnUiThread { app.edit(null, listOf(Change("list", beach().id, mapOf("archived" to kotlinx.serialization.json.JsonPrimitive(true))))) }
            see("Bring back"); phone.onRoot().performTouchInput { click(spot) }; Thread.sleep(500); assertTrue("a stray tap brought the list back", beach().archived)
            press(if (phone.onAllNodes(hasText("Bring back") and hasClickAction()).fetchSemanticsNodes().isEmpty()) "Bring back from archive" else "Bring back"); phone.waitUntil(20_000) { !beach().archived }
        }
        press("Beach picnic"); addItems("Napkins"); settle(); archivedUnder(phone.onNodeWithContentDescription("Edit Napkins").fetchSemanticsNode().boundsInRoot.center)
        onList(); listSettings(); settle(); archivedUnder(phone.onNode(hasText("Archive list") and hasClickAction()).fetchSemanticsNode().boundsInRoot.center); onList(); tick("Napkins"); ticked("Napkins", true); back(); sent()
        // Someone else gives it a shorter name at such a moment: everything below moves up, and what came under the finger must not be pressed.
        val hut = beach().id; val long = "Everything to bring along to the cabin for the weekend"
        fun rename(name: String) { phone.runOnUiThread { app.edit(null, listOf(Change("list", hut, mapOf("name" to kotlinx.serialization.json.JsonPrimitive(name))))) }; see(name) }
        fun renamedUnder(row: String) { rename(long); settle(); val spot = phone.onNode(hasText(row) and hasClickAction()).fetchSemanticsNode().boundsInRoot.let { androidx.compose.ui.geometry.Offset(it.center.x, it.bottom - 8) }
            rename("Hut"); phone.onRoot().performTouchInput { click(spot) }; Thread.sleep(500) }
        press("Beach picnic"); listSettings(); renamedUnder("Restore removed items"); see("Archive list"); assertFalse("a stray tap archived the list", app.store.view.value.lists.getValue(hut).archived)
        press("Shared with"); see("Also people who join later."); renamedUnder("Just me"); phone.onNode(hasText("Everyone") and hasClickAction()).assertIsNotSelected()
        press("Everyone"); phone.onNode(hasText("Everyone") and hasClickAction()).assertIsSelected(); back(); press("Leave"); see("Archive list"); back(); onList(); back(); rename("Beach picnic"); sent()
        press("Settings"); see("To sign out a lost phone, open InkLists in a web browser on a computer or another phone."); phone.onNodeWithText("Archived lists").assertDoesNotExist(); back(); see("New list")
    }
    private fun see(a: String, or: String) = phone.waitUntil(20_000) { listOf(a, or).any { phone.onAllNodes(hasText(it, substring = true)).fetchSemanticsNodes().isNotEmpty() } }

    @Test fun step3_offlineEdits() {
        see("Offline"); press("Groceries"); addItems("Batteries"); see("1 change will be sent later")
        tick("Eggs"); ticked("Eggs", true); see("2 changes will be sent later"); shot("08-offline")
        listSettings(); press("Shared with"); see("There is no connection. Try again when you have a signal."); press("Try again"); see("There is no connection"); back(); see("Archive list")
    }
    @Test fun step4_stillThereAfterARestart() {
        see("Offline. 2 changes will be sent later"); press("Groceries"); see("Batteries"); ticked("Eggs", true); assertEquals(2, waiting())
    }
    /** The app is open and showing Offline when the signal returns: nobody presses anything. */
    @Test fun step5_sentWhenTheSignalReturns() {
        see("Offline"); press("Groceries")
        File(phone.activity.filesDir, "ready").writeText("1")
        phone.waitUntil(60_000) { waiting() == 0 }; gone("Offline"); see("Batteries"); see("Coffee")
    }
    /** Nothing waits to be sent, so only the signal itself can set off the next try. */
    @Test fun step5b_freshWhenTheSignalReturns() {
        see("Offline"); assertEquals(0, waiting()); press("Groceries"); listSettings(); press("Shared with"); see("There is no connection")
        File(phone.activity.filesDir, "ready").writeText("1")
        phone.waitUntil(60_000) { phone.onAllNodes(hasText("Also people who join later.", substring = true)).fetchSemanticsNodes().isNotEmpty() }; back(); back() // the page opened without a signal recovers by itself
        phone.waitUntil(60_000) { phone.onAllNodes(hasText("Tea")).fetchSemanticsNodes().isNotEmpty() }; gone("Offline")
    }
    @Test fun step6_offlineOnceMore() { see("Offline"); press("Groceries"); addItems("Candles"); see("1 change will be sent later") }
    @Test fun step7_signedOutByTheServer() {
        see("You were signed out"); see("1 change by A is not saved yet"); phone.onNodeWithText("Groceries").assertDoesNotExist(); shot("09-signed-out")
        type("Server address", server); type("Username", "Zoe"); type("Password", "x"); press("Sign in"); see("If this is not A, 1 change by A will be lost") // asks before it drops anything
        type("Username", " a "); type("Password", "A-password"); press("Sign in") // capitals and spaces do not matter
        press("Groceries"); see("Candles"); sent(); press("Hide"); see("Show") // the choice outlived being signed out
    }
    /** Keep the phone's database busy, so that a save takes as long as [work]. Longer than about 2 s and the save fails. */
    private fun slowly(work: () -> Unit) = android.database.sqlite.SQLiteDatabase.openDatabase(phone.activity.getDatabasePath("inklists.db").path, null, 0).use { db ->
        db.beginTransaction(); try { work() } finally { db.endTransaction() }
    }
    /** Press at once, wherever it is by now, as a screen reader does. */
    private fun now(button: SemanticsMatcher) = phone.onNode(button and hasClickAction()).performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.OnClick)
    private fun typed(text: String) = phone.onNode(hasSetTextAction() and hasText(text))
    @Test fun step7b_slowSaves() {
        press("Groceries"); press("Add"); type("Item", "Slow one"); settle()
        // Left while it was saving, and opened again: the old save must not close the new page.
        slowly { now(hasText("Done")); now(hasContentDescription("Back")); now(hasText("Add")); type("Item", "A draft") }
        sent(); Thread.sleep(500); typed("A draft").assertExists()
        // Android starts the screen again during a save: the new one hears that it is saved, and does not offer it again.
        type("Item", "Only once"); settle(); slowly { now(hasText("Add")); phone.activityRule.scenario.recreate() }
        see("Added: Only once"); typed("Only once").assertDoesNotExist(); settle()
        type("Item", "And leave"); settle(); slowly { now(hasText("Done")); phone.activityRule.scenario.recreate() }
        onList(); sent()
        // The page closes once it is saved, so the box takes no more letters: they would go with it.
        press("Add"); type("Item", "Closing"); settle(); slowly { now(hasText("Done")); type("Item", "Too late"); typed("Closing").assertExists() }; onList(); sent()
        press("Add"); type("Item", "Next one"); settle(); slowly { now(hasText("Add")); type("Item", "Being typed") }; see("Added: Next one"); typed("Being typed").assertExists() // this one stays open
    }
    /** The sign-in on the phone can no longer be read. What was not sent is shown before anyone signs in, also after a restart. */
    @Test fun step11_signInDamaged() {
        val app = phone.activity.application as InkLists
        see("Server address"); signIn("A-password"); see("New list"); sent()
        android.database.sqlite.SQLiteDatabase.openDatabase(phone.activity.getDatabasePath("inklists.db").path, null, 0).use { db ->
            db.execSQL("INSERT INTO waiting (row) VALUES (?)", arrayOf(org.inklists.core.json.encodeToString(org.inklists.core.Kept.serializer(), org.inklists.core.Kept(org.inklists.core.Op("op-damaged", "item", "item-damaged", mapOf("text" to kotlinx.serialization.json.JsonPrimitive("Unsent rope")), 1, 1, create = true, list = "list-damaged")))))
            db.execSQL("UPDATE meta SET row = '{half'")
        }
        kotlinx.coroutines.runBlocking { app.store.load() }
        see("Not saved"); see("Unsent rope"); press("OK"); see("Server address")
    }
    /** What the server cannot keep is told on every page until it is read; a half-typed item waits behind it. */
    private fun refused(text: String) { val app = phone.activity.application as InkLists
        phone.runOnUiThread { app.edit(null, listOf(org.inklists.core.Change("item", org.inklists.core.newId(), mapOf("text" to kotlinx.serialization.json.JsonPrimitive(text)), create = true, list = "a-list-long-gone"))) } }
    @Test fun step7c_notSaved() {
        press("Groceries"); press("Add"); type("Item", "A draft"); refused("Lamp oil"); see("Not saved"); see("Lamp oil"); shot("22-not-saved")
        press("OK"); gone("Not saved"); typed("A draft").assertExists()
        refused("Rope"); see("Not saved"); see("Rope"); phone.onNodeWithText("Lamp oil").assertDoesNotExist()
    }
    @Test fun step7d_stillNotSavedAfterARestart() { see("Not saved"); see("Rope"); press("OK"); see("New list"); phone.onNodeWithText("Rope").assertDoesNotExist() }
    @Test fun step7e_offlineInTwoLists() {
        see("Offline"); press("Hardware store"); addItems("Hinges"); back(); press("Groceries"); addItems("Kept one"); see("2 changes will be sent later")
    }
    /** Meanwhile the first of them was taken away. Its page is open when the phone hears of it, with an item half typed. */
    @Test fun step7f_listTakenAway() {
        see("Offline"); press("Hardware store"); see("Hinges"); press("Add"); type("Item", "Half typed")
        File(phone.activity.filesDir, "ready").writeText("1")
        phone.waitUntil(60_000) { phone.onAllNodes(hasText("Not saved")).fetchSemanticsNodes().isNotEmpty() }
        see("Hinges (Hardware store)"); see("“Hardware store” is no longer shared with you."); phone.onNodeWithText("Kept one", substring = true).assertDoesNotExist(); shot("28-taken-away")
        press("OK"); see("New list"); phone.onNodeWithText("Hardware store").assertDoesNotExist(); assertEquals(0, waiting())
    }
    @Test fun step8_longListAndSettings() {
        press("Camping"); see("Item 1"); shot("10-long-list"); sameHeights()
        // A long item is whole in Edit, and its box stays above the keyboard, so what is typed is in sight.
        pencil("A long one"); see("mallet from the shed")
        val edit = phone.onNode(hasContentDescription("Item") and hasSetTextAction()); edit.performTextInput(" today"); shot("15-edit-long")
        edit.fetchSemanticsNode().let { assertEquals(it.size.height.toFloat(), it.boundsInRoot.height, 1f)
            val window = phone.activity.window.decorView; val keys = window.rootWindowInsets.getInsets(android.view.WindowInsets.Type.ime()).bottom
            assertTrue("the keyboard is open", keys > 0); assertTrue(it.boundsInWindow.bottom <= window.height - keys) }
        repeat(2) { androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK) }; settle(); see("shed today") // Back twice only closes the keyboard
        androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK); see("What you typed will be lost."); press("Stay"); see("shed today")
        press("Save"); onList()
        // A second tap, while the rows have just moved up under the finger, ticks nothing.
        settle(); val spot = box("Item 1").fetchSemanticsNode().boundsInRoot.center
        phone.onRoot().performTouchInput { click(spot) }; phone.waitUntil(5_000) { box("Item 2").fetchSemanticsNode().boundsInRoot.contains(spot) }
        phone.onRoot().performTouchInput { click(spot) }; Thread.sleep(300); ticked("Item 2", false); phone.onNode(isToggleable() and hasText("Item 1")).assertDoesNotExist(); press("Undo"); ticked("Item 1", false) // hidden here too: one choice for all lists
        // Nor does one that lands just after a page opened.
        back(); see("New list"); settle(); val row = phone.onNode(hasText("Camping") and hasClickAction()).fetchSemanticsNode().boundsInRoot.center
        phone.onRoot().performTouchInput { click(row) }; see("Item 1"); phone.onRoot().performTouchInput { click(row) }; Thread.sleep(300)
        assertEquals(0, phone.onAllNodes(isToggleable() and isOn()).fetchSemanticsNodes().size); onList(); settle()
        box("Item 1").assertIsDisplayed(); phone.onRoot().performTouchInput { swipeUp(startY = 500f, endY = 200f) }
        phone.waitUntil(5_000) { phone.onAllNodes(isToggleable() and hasText("Item 1")).fetchSemanticsNodes().isEmpty() }; see("Item 6"); shot("11-scrolled")
        pencil("Item 6"); see("Edit item"); back(); see("Item 6"); phone.onNode(isToggleable() and hasText("Item 1")).assertDoesNotExist() // still where it was
        // Showing and hiding at the end of a long list moves nothing either.
        tick("Item 6"); gone("Item 6"); tick("Item 7"); gone("Item 7")
        repeat(8) { settle(); phone.onRoot().performTouchInput { swipeUp(startY = 500f, endY = 150f) } }
        see("Completed (2)"); settle(); val places = { listOf("Completed (2)", "Item 24", "Item 23").map(::top) }; val were = places()
        press("Show"); see("Hide"); settle(); assertEquals(were, places()); press("Hide"); see("Show"); settle(); assertEquals(were, places())
        back(); press("Settings"); shot("12-settings"); press("Sign out of this phone"); shot("13-sign-out"); press("Sign out"); see("Server address")
        phone.onNodeWithText("Groceries").assertDoesNotExist(); assertEquals(0, waiting())
    }
    /** Rows are all as high as each other, long words or not, so the lines stay put when the list scrolls. */
    private fun sameHeights() {
        val rows = phone.onAllNodes(isToggleable()).fetchSemanticsNodes().map { it.layoutInfo.height }
        assertTrue(rows.size >= 4); assertEquals(1, rows.toSet().size)
    }

    private fun eye(does: String) { settle(); phone.onNodeWithContentDescription("$does password").performClick() }

    @Test fun step9_invite() {
        press("Use invite"); type("Invite link", "$server/#invite=${args.getString("invite")}"); press("Next"); see("Hello, Dee"); see("New password for 10.0.2.2")
        val box = "New password for ${server.substringAfter("://")}"; type(box, "short"); press("Next"); see("at least 8 characters.")
        settle(); phone.onNodeWithContentDescription(box).fetchSemanticsNode().let { assertEquals("the whole box shows, with the message and the keyboard", it.size.height.toFloat(), it.boundsInRoot.height, 1f) }
        type(box, "Dee-password")
        phone.onNode(hasText("Dee-password")).assertDoesNotExist(); eye("Show"); see("Dee-password"); shot("14-invite"); eye("Hide"); gone("Dee-password"); press("Next")
        type("The same password again", "Dee-passwort"); press("Save"); see("The passwords are not the same"); phone.onNodeWithText("The passwords", substring = true).assertIsDisplayed(); shot("18-not-the-same")
        press("Back"); see("New password for"); press("Next"); type("The same password again", "Dee-password"); eye("Show"); shot("19-again"); press("Save"); see("Groceries") // the invite was not used up
        press("Settings"); see("Sign out of this phone"); phone.onNodeWithText("Invite someone").assertDoesNotExist() // Dee may not
    }
    @Test fun step10_signOutWithoutTheServer() {
        see("Offline"); press("Groceries"); addItems("Never sent"); back(); press("Settings"); press("Sign out of this phone"); press("Sign out")
        see("1 change made on this phone could not be sent"); see("still counts this phone as signed in")
        phone.onNodeWithText("Sign out now").performClick(); Thread.sleep(500); see("Sign out now"); assertEquals("a double tap agrees to nothing", 1, waiting()); shot("17-sign-out-offline"); press("Sign out now"); see("Server address")
        phone.onNodeWithText("Groceries").assertDoesNotExist(); assertEquals(0, waiting()); assertNull((phone.activity.application as InkLists).store.view.value.meta.token)
    }
}

package org.inklists.app

import android.os.SystemClock
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.FlingBehavior
import androidx.compose.foundation.gestures.ScrollScope
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.changedToDownIgnoreConsumed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.mudita.mmd.R
import com.mudita.mmd.components.buttons.ButtonMMD
import com.mudita.mmd.components.buttons.OutlinedButtonMMD
import com.mudita.mmd.components.lazy.LazyColumnMMD
import com.mudita.mmd.components.text.TextMMD
import com.mudita.mmd.components.text_field.TextFieldDefaultsMMD
import com.mudita.mmd.components.text_field.TextFieldMMD
import com.mudita.mmd.components.top_app_bar.TopAppBarMMD
import kotlinx.coroutines.launch

private val LINE = 2.dp
/** The line under the top bar and over the buttons, as Mudita draws it. Rows all share one thinner line. */
private val EDGE = 3.dp
val SIDE = 16.dp

/** Every row of a list is this high, so the lines land in the same places when it scrolls: two lines of words, at any text size. */
@Composable
fun rowHeight(): Dp = with(LocalDensity.current) { maxOf(56.dp, (ROW_LINE_HEIGHT * 2).toDp() + 12.dp) }
val ROW_LINE_HEIGHT = 22.sp

/** What to tell the person. Each is new, so the same words twice are shown twice. */
class Say(val text: String = "")

/** [changes]: what the page asks now, if that can change under a finger. Title on top, main buttons at the bottom under the thumb (and above the keyboard), the rest between two thick lines. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Page(
    title: String,
    onBack: (() -> Unit)? = null,
    action: Pair<String, () -> Unit>? = null,
    scroll: Boolean = true,
    error: Say = Say(),
    changes: Any = Unit,
    buttons: (@Composable RowScope.() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) = Column(Modifier.fillMaxSize().background(Color.White).safeDrawingPadding().ignoreStrayTaps(changes)) {
    TopAppBarMMD(
        title = { TextMMD(title, Modifier.semantics { heading() }, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        navigationIcon = {
            if (onBack != null) Box(Modifier.size(48.dp).clickable(role = Role.Button, onClick = onBack).semantics { contentDescription = "Back" }, Alignment.Center) {
                Icon(painterResource(org.inklists.app.R.drawable.back), null, Modifier.size(28.dp))
            }
        },
        actions = {
            if (action != null) Press(action.first, onClick = action.second)
        },
        windowInsets = WindowInsets(0),
        showDivider = false, // the kit draws it 1 dp thin, not the 3 dp of its own guidelines
    )
    Line(EDGE)
    if (scroll) Scrolling(Modifier.weight(1f).fillMaxWidth(), error, content) else Column(Modifier.weight(1f).fillMaxWidth(), content = content)
    if (buttons != null) {
        Line(EDGE)
        Row(Modifier.fillMaxWidth().padding(horizontal = SIDE, vertical = 5.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically, buttons)
    }
}

/** How high the part of the page between the lines is now; a box to type in stays within it, and so keeps its cursor in sight. */
private val LocalRoom = compositionLocalOf { Dp.Infinity }

/**
 * Whatever does not fit scrolls, and then always shows it can, with the arrows and bar of the kit's lists. Those belong to
 * the kit's lists alone and need more height than is left above a keyboard, so here the bar gives way and the arrows stay.
 * When something in it comes, goes or gets another line, such as a notice or a list's new name, what is below it has moved.
 */
@Composable
private fun Scrolling(modifier: Modifier, error: Say, content: @Composable ColumnScope.() -> Unit) {
    var tall by remember { mutableIntStateOf(0) }
    Row(modifier.ignoreStrayTaps(tall)) { Scrolled(error, { tall = it }, content) }
}

@Composable
private fun RowScope.Scrolled(error: Say, onHeight: (Int) -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val state = rememberScrollState()
    LaunchedEffect(error) { if (error.text.isNotEmpty()) state.scrollTo(0) } // it is at the top, and the person may be further down
    val scope = rememberCoroutineScope()
    var height by remember { mutableIntStateOf(0) }
    Column(Modifier.weight(1f).fillMaxHeight().onSizeChanged { height = it.height }.verticalScroll(state, flingBehavior = NoGliding)) {
        Column(Modifier.onSizeChanged { onHeight(it.height) }) {
            Notice(error.text)
            CompositionLocalProvider(LocalRoom provides if (height == 0) Dp.Infinity else with(LocalDensity.current) { height.toDp() }) { content() }
        }
    }
    if (state.maxValue in 1 until Int.MAX_VALUE) Column(Modifier.width(44.dp).fillMaxHeight(), horizontalAlignment = Alignment.CenterHorizontally) {
        val room = with(LocalDensity.current) { height.toDp() } >= 150.dp
        @Composable
        fun arrow(up: Boolean) {
            val more = if (up) state.value > 0 else state.value < state.maxValue
            val icon = if (up) { if (more) R.drawable.chevron_filled_up else R.drawable.chevron_dotted_up } else if (more) R.drawable.chevron_filled_down else R.drawable.chevron_dotted_down
            Box(Modifier.fillMaxWidth().then(if (room) Modifier.height(48.dp) else Modifier.weight(1f))
                .clickable(role = Role.Button) { scope.launch { state.scrollTo((state.value + (if (up) -1 else 1) * height * 3 / 4).coerceIn(0, state.maxValue)) } }
                .semantics { contentDescription = if (up) "Scroll up" else "Scroll down" }, Alignment.Center) {
                Icon(painterResource(icon), null, Modifier.size(20.dp))
            }
        }
        arrow(up = true)
        if (room) Canvas(Modifier.width(8.dp).weight(1f)) {
            val round = CornerRadius(size.width / 2)
            drawRoundRect(Color.Black, Offset(1f, 1f), Size(size.width - 2f, size.height - 2f), round, Stroke(1.dp.toPx()))
            val part = size.height * height / (height + state.maxValue)
            drawRoundRect(Color.Black, Offset(0f, (size.height - part) * state.value / state.maxValue), Size(size.width, part), round)
        }
        arrow(up = false)
    }
}

private object NoGliding : FlingBehavior { override suspend fun ScrollScope.performFling(initialVelocity: Float) = initialVelocity }

/** E Ink shows a change late, so people tap twice, or tap what was there a moment ago. */
const val STRAY_MS = 600L

/** Ignore taps for a moment after [what] is on the screen changes places, and a tap that was under way when it did. */
@Composable
fun Modifier.ignoreStrayTaps(what: Any): Modifier {
    val moved by rememberUpdatedState(remember(what) { SystemClock.uptimeMillis() })
    return pointerInput(Unit) {
        awaitPointerEventScope {
            var pressed = 0L
            while (true) {
                val e = awaitPointerEvent(PointerEventPass.Initial)
                if (e.changes.any { it.changedToDownIgnoreConsumed() }) pressed = SystemClock.uptimeMillis()
                if (pressed < moved + STRAY_MS) e.changes.forEach { it.consume() }
            }
        }
    }
}

/** The kit's list, for rows of [rowHeight]. [order]: which rows, in which order. */
@Composable
fun ColumnScope.Rows(order: Any, content: LazyListScope.() -> Unit) {
    val state = rememberLazyListState()
    // The kit moves 4 rows at a time. With large text fewer fit, and some would never be seen.
    val step by remember { derivedStateOf { state.layoutInfo.run { visibleItemsInfo.count { it.offset >= 0 && it.offset + it.size <= viewportEndOffset } }.coerceIn(1, 4) } }
    LazyColumnMMD(Modifier.weight(1f).ignoreStrayTaps(order), state, PaddingValues(0.dp), scrollStep = step, content = content)
}

@Composable
fun RowScope.MainButton(label: String, onClick: () -> Unit) = ButtonMMD(onClick, Modifier.weight(1f).heightIn(min = 48.dp), contentPadding = PaddingValues(6.dp)) { ButtonWords(label) }

@Composable
fun RowScope.OtherButton(label: String, onClick: () -> Unit) = OutlinedButtonMMD(onClick, Modifier.weight(1f).heightIn(min = 48.dp), contentPadding = PaddingValues(6.dp)) { ButtonWords(label) }

/** Grows with the phone's text size only as far as three buttons side by side can. */
@Composable
private fun ButtonWords(label: String) {
    val scale = LocalDensity.current.fontScale
    TextMMD(label, fontSize = 18.sp * (minOf(scale, 1.2f) / scale), fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

@Composable
fun Words(text: String, bold: Boolean = false, small: Boolean = false) = TextMMD(text, Modifier.padding(horizontal = SIDE, vertical = if (small) 6.dp else 10.dp), fontSize = if (small) 15.sp else 17.sp, fontWeight = if (bold) FontWeight.Bold else null)

/** A message that a screen reader also says aloud. Empty: nothing at all. */
@Composable
fun Notice(text: String, below: Boolean = false) {
    if (text.isEmpty()) return
    if (below) Line(ROW_LINE)
    TextMMD(text, Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite }.padding(horizontal = SIDE, vertical = 8.dp), fontSize = 15.sp, fontWeight = FontWeight.Bold)
    if (!below) Line(ROW_LINE)
}

/** In whole dots, because half a dot would be grey. */
@Composable
private fun Line(thick: Dp) = Spacer(Modifier.fillMaxWidth().height(with(LocalDensity.current) { thick.roundToPx().toDp() }).background(Color.Black))

/** The one line between rows: thin, solid and black. */
val ROW_LINE = 1.dp
fun Modifier.lineBelow() = drawBehind {
    val h = ROW_LINE.roundToPx().toFloat() // whole dots, so every line is equally thick
    drawRect(Color.Black, Offset(0f, size.height - h), Size(size.width, h))
}

/** A whole row to press, with something small on the [right] (read aloud as [rightSays]) or, in a menu, a line [about] what it does. [opens] a page, or does something at once; very large words need the room of the arrow. */
@Composable
fun BigRow(text: String, right: String = "", about: String = "", opens: Boolean = true, rightSays: String = right, onClick: () -> Unit) = Row(
    Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).lineBelow().then(if (about.isEmpty()) Modifier.height(rowHeight()) else Modifier.heightIn(min = rowHeight())).padding(horizontal = SIDE),
    Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
) {
    TwoLines(text, about, Modifier.weight(1f))
    if (right.isNotEmpty()) TextMMD(right, Modifier.semantics { contentDescription = rightSays }, fontSize = 16.sp, maxLines = 1)
    if (opens && LocalDensity.current.fontScale < 1.6f) Icon(painterResource(org.inklists.app.R.drawable.opens), null, Modifier.size(20.dp))
}

/** The name of a choice, and in a menu what it does. */
@Composable
fun TwoLines(text: String, about: String, modifier: Modifier) = Column(modifier.padding(vertical = if (about.isEmpty()) 0.dp else 6.dp)) {
    TextMMD(text, fontSize = 18.sp, lineHeight = ROW_LINE_HEIGHT, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
    if (about.isNotEmpty()) TextMMD(about, fontSize = 15.sp, lineHeight = 18.sp)
}

/** A small button: the outline is small, the part that can be pressed is not. */
@Composable
fun Press(label: String, says: String = label, onClick: () -> Unit) = Box(
    Modifier.clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = says }.heightIn(min = 48.dp).padding(horizontal = 12.dp), Alignment.Center,
) {
    TextMMD(label, Modifier.border(LINE, Color.Black, RoundedCornerShape(8.dp)).padding(horizontal = 10.dp, vertical = 5.dp), fontSize = 16.sp, fontWeight = FontWeight.Bold, maxLines = 2)
}

@Composable
fun NewLabel() = TextMMD("New", Modifier.border(LINE, Color.Black, RoundedCornerShape(4.dp)).padding(horizontal = 6.dp, vertical = 1.dp), fontSize = 14.sp, fontWeight = FontWeight.Bold)

/** A labelled box to type in. With [focus] the keyboard opens at once, with the cursor after what is there; there is little room then, so without [showLabel] the page title says what it is for. */
@Composable
fun Box(
    label: String, value: String, onChange: (String) -> Unit, focus: Boolean = false, showLabel: Boolean = true, secret: Boolean = false, correct: Boolean = true, singleLine: Boolean = true,
    capitals: KeyboardCapitalization = KeyboardCapitalization.None, type: KeyboardType = KeyboardType.Text, onDone: (() -> Unit)? = null,
) {
    val asks = remember { FocusRequester() }
    var seen by remember { mutableStateOf(false) } // a secret one starts hidden, every time
    var field by remember { mutableStateOf(TextFieldValue(value, TextRange(value.length))) }
    if (field.text != value) field = TextFieldValue(value, TextRange(value.length))
    if (!showLabel) Spacer(Modifier.height(4.dp)) else TextMMD(label, Modifier.padding(start = SIDE, end = SIDE, top = 8.dp, bottom = 2.dp), fontSize = 16.sp, fontWeight = FontWeight.Bold)
    TextFieldMMD(field, { val typed = it.text != field.text; field = it; if (typed) onChange(it.text) },
        Modifier.fillMaxWidth().padding(horizontal = SIDE).heightIn(max = maxOf(LocalRoom.current - 8.dp, 56.dp)).border(LINE, Color.Black, RoundedCornerShape(8.dp)).focusRequester(asks).semantics { contentDescription = label },
        colors = TextFieldDefaultsMMD.colors(focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent, focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent),
        trailingIcon = if (!secret) null else ({
            Box(Modifier.size(48.dp).clickable(role = Role.Button) { seen = !seen }.semantics { contentDescription = if (seen) "Hide password" else "Show password" }, Alignment.Center) {
                Icon(painterResource(if (seen) org.inklists.app.R.drawable.eye_crossed else org.inklists.app.R.drawable.eye), null, Modifier.size(26.dp), tint = Color.Unspecified) // it has white in it
            }
        }),
        singleLine = singleLine, maxLines = if (singleLine) 1 else 6,
        visualTransformation = if (secret && !seen) PasswordVisualTransformation() else VisualTransformation.None,
        keyboardOptions = KeyboardOptions(capitals, if (secret || !correct || type == KeyboardType.Uri) false else null, if (secret) KeyboardType.Password else type, if (onDone != null) ImeAction.Done else ImeAction.Next),
        keyboardActions = if (onDone != null) KeyboardActions(onDone = { onDone() }) else KeyboardActions.Default)
    if (focus) LaunchedEffect(Unit) { asks.requestFocus() }
}

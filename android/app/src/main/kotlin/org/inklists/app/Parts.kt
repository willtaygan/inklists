package org.inklists.app

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.mudita.mmd.components.buttons.ButtonMMD
import com.mudita.mmd.components.buttons.OutlinedButtonMMD
import com.mudita.mmd.components.divider.HorizontalDividerMMD
import com.mudita.mmd.components.text.TextMMD
import com.mudita.mmd.components.text_field.TextFieldDefaultsMMD
import com.mudita.mmd.components.text_field.TextFieldMMD

private val LINE = 2.dp
val SIDE = 16.dp

/** Title on top, main buttons at the bottom under the thumb (and above the keyboard), the rest between two thick lines. */
@Composable
fun Page(
    title: String,
    onBack: (() -> Unit)? = null,
    action: Pair<String, () -> Unit>? = null,
    scroll: Boolean = true,
    buttons: (@Composable RowScope.() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) = Column(Modifier.fillMaxSize().background(Color.White).safeDrawingPadding()) {
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp), verticalAlignment = Alignment.CenterVertically) {
        if (onBack != null) TextMMD("←", Modifier.clickable(onClickLabel = "Back", role = Role.Button, onClick = onBack)
            .semantics { contentDescription = "Back" }.padding(start = SIDE, end = 12.dp, top = 10.dp, bottom = 10.dp), fontSize = 24.sp)
        TextMMD(title, Modifier.weight(1f).padding(start = if (onBack == null) SIDE else 0.dp).semantics { heading() },
            fontSize = 21.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (action != null) TextMMD(action.first, Modifier.clickable(role = Role.Button, onClick = action.second).padding(horizontal = SIDE, vertical = 14.dp), fontSize = 17.sp, fontWeight = FontWeight.Bold)
    }
    HorizontalDividerMMD(thickness = LINE)
    Column(Modifier.weight(1f).fillMaxWidth().then(if (scroll) Modifier.verticalScroll(rememberScrollState()) else Modifier), content = content)
    if (buttons != null) {
        HorizontalDividerMMD(thickness = LINE)
        Row(Modifier.fillMaxWidth().padding(horizontal = SIDE, vertical = 9.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically, buttons)
    }
}

@Composable
fun RowScope.MainButton(label: String, onClick: () -> Unit) = ButtonMMD(onClick, Modifier.weight(1f).heightIn(min = 44.dp), shape = RoundedCornerShape(22.dp), contentPadding = PaddingValues(6.dp)) { ButtonWords(label) }

@Composable
fun RowScope.OtherButton(label: String, onClick: () -> Unit) = OutlinedButtonMMD(onClick, Modifier.weight(1f).heightIn(min = 44.dp), shape = RoundedCornerShape(22.dp),
    border = BorderStroke(LINE, Color.Black), contentPadding = PaddingValues(6.dp)) { ButtonWords(label) }

@Composable
private fun ButtonWords(label: String) = TextMMD(label, fontSize = 18.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)

@Composable
fun Words(text: String, bold: Boolean = false) = TextMMD(text, Modifier.padding(horizontal = SIDE, vertical = 10.dp), fontSize = 17.sp, fontWeight = if (bold) FontWeight.Bold else null)

/** A message that a screen reader also says aloud. Empty: nothing at all. */
@Composable
fun Notice(text: String, below: Boolean = false) {
    if (text.isEmpty()) return
    if (below) HorizontalDividerMMD(thickness = 1.dp)
    TextMMD(text, Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite }.padding(horizontal = SIDE, vertical = 8.dp), fontSize = 15.sp, fontWeight = FontWeight.Bold)
    if (!below) HorizontalDividerMMD(thickness = 1.dp)
}

/** The thin dashed line between rows, as in the mock-up. */
fun Modifier.dashedBelow() = drawBehind {
    drawLine(Color.Black, Offset(0f, size.height - 1f), Offset(size.width, size.height - 1f), 1.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 3.dp.toPx())))
}

/** A whole row to press, with something small on the right. */
@Composable
fun BigRow(text: String, right: String = "", onClick: () -> Unit) = Row(
    Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).dashedBelow().heightIn(min = 55.dp).padding(horizontal = SIDE, vertical = 8.dp),
    Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
) {
    TextMMD(text, Modifier.weight(1f), fontSize = 18.sp, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
    if (right.isNotEmpty()) TextMMD(right, fontSize = 16.sp)
}

/** Words to press. */
@Composable
fun Press(label: String, says: String = label, onClick: () -> Unit) = TextMMD(label,
    Modifier.clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = says }.padding(horizontal = SIDE, vertical = 13.dp),
    fontSize = 16.sp, fontWeight = FontWeight.Bold, textDecoration = TextDecoration.Underline)

@Composable
fun NewLabel() = TextMMD("New", Modifier.padding(end = SIDE).border(LINE, Color.Black, RoundedCornerShape(4.dp)).padding(horizontal = 6.dp, vertical = 1.dp), fontSize = 14.sp, fontWeight = FontWeight.Bold)

/** A labelled box to type in. With [focus] the keyboard opens at once, with the cursor after what is there; there is little room then, so without [showLabel] the page title says what it is for. */
@Composable
fun Box(
    label: String, value: String, onChange: (String) -> Unit, focus: Boolean = false, showLabel: Boolean = true, secret: Boolean = false, singleLine: Boolean = true,
    capitals: KeyboardCapitalization = KeyboardCapitalization.None, type: KeyboardType = KeyboardType.Text, onDone: (() -> Unit)? = null,
) {
    val asks = remember { FocusRequester() }
    var field by remember { mutableStateOf(TextFieldValue(value, TextRange(value.length))) }
    if (field.text != value) field = TextFieldValue(value, TextRange(value.length))
    if (!showLabel) Spacer(Modifier.height(8.dp)) else TextMMD(label, Modifier.padding(start = SIDE, end = SIDE, top = 12.dp, bottom = 4.dp), fontSize = 16.sp, fontWeight = FontWeight.Bold)
    TextFieldMMD(field, { val typed = it.text != field.text; field = it; if (typed) onChange(it.text) },
        Modifier.fillMaxWidth().padding(horizontal = SIDE).border(LINE, Color.Black, RoundedCornerShape(7.dp)).focusRequester(asks).semantics { contentDescription = label },
        colors = TextFieldDefaultsMMD.colors(focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent, focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent),
        singleLine = singleLine, maxLines = if (singleLine) 1 else 6,
        visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
        keyboardOptions = KeyboardOptions(capitals, if (secret || type == KeyboardType.Uri) false else null, if (secret) KeyboardType.Password else type, if (onDone != null) ImeAction.Done else ImeAction.Next),
        keyboardActions = if (onDone != null) KeyboardActions(onDone = { onDone() }) else KeyboardActions.Default)
    if (focus) LaunchedEffect(Unit) { asks.requestFocus() }
}

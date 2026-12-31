package org.inklists.core

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement

/** The JSON of docs/API.md. New fields may appear in replies: ones we do not know are ignored. */
@OptIn(ExperimentalSerializationApi::class)
val json = Json { ignoreUnknownKeys = true; explicitNulls = false }

@Serializable
data class ListRow(
    val id: String,
    val name: String,
    val archived: Boolean = false,
    /** `me`, `everyone` or `chosen`. Null: kept here since before lists could be private, so everyone. */
    val shared: String? = null,
    @SerialName("created_at") val createdAt: Long = 0,
    val rev: Long = 0,
)

@Serializable
data class ItemRow(
    val id: String,
    val list: String,
    val text: String,
    val done: Boolean = false,
    @SerialName("done_at") val doneAt: Long? = null,
    val deleted: Boolean = false,
    @SerialName("deleted_at") val deletedAt: Long? = null,
    @SerialName("created_at") val createdAt: Long = 0,
    @SerialName("changed_by") val changedBy: String? = null,
    val rev: Long = 0,
)

@Serializable
data class Person(val id: String, val name: String, @SerialName("is_admin") val isAdmin: Boolean = false, @SerialName("can_invite") private val canInvite: Boolean = false) {
    /** An older server does not send `can_invite`. */
    val invites get() = isAdmin || canInvite
}

/** One edit, exactly as it is sent. `set` holds only the fields being changed. */
@Serializable
data class Op(
    val id: String,
    val type: String,
    val target: String,
    val set: Map<String, JsonElement>,
    @SerialName("made_at") val madeAt: Long,
    val base: Long,
    val create: Boolean = false,
    val list: String? = null,
    @SerialName("only_if_done") val onlyIfDone: Boolean = false,
    val undoes: String? = null,
)

@Serializable
data class SyncRequest(val epoch: String, val cursor: Long, val now: Long, val ops: List<Op>)

/** What became of one edit: `applied`, `gone` and so on. */
@Serializable
data class Result(val id: String, val status: String)

/** No defaults for what the merge depends on: a reply without them is not a reply, and changes nothing. */
@Serializable
data class SyncReply(
    val ok: Boolean,
    val epoch: String,
    val cursor: Long,
    val reset: Boolean,
    val lists: List<ListRow>,
    val items: List<ItemRow>,
    val me: Person? = null,
    val results: List<Result> = emptyList(),
    /** Every list this person may see now. Null from a server that does not know private lists yet. */
    @SerialName("list_ids") val listIds: List<String>? = null,
)

@Serializable
data class Sees(val id: String, val name: String, val sees: Boolean = false)

/** Who sees a list. [people]: everybody when this person [canChange] it, otherwise only those who see it.
 *  [othersAdd]: its maker lets the others on it add people. [canAdd]: whom this person may add that way, or null if they may not. */
@Serializable
data class Sharing(val shared: String, val maker: String, @SerialName("can_change") val canChange: Boolean, val people: List<Sees>,
    @SerialName("others_add") val othersAdd: Boolean = false, @SerialName("can_add") val canAdd: List<Sees>? = null)

/** What this phone knows about itself. `token` is already encrypted when it gets here. */
@Serializable
data class Meta(
    val epoch: String = "",
    val cursor: Long = 0,
    val me: Person? = null,
    val server: String = "",
    val token: String? = null,
) {
    val signedIn get() = me != null && token != null
}

package org.inklists.core

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put

/** The server said no, or did not answer. [message] can be shown. Status 0 means nothing answered. */
class Refused(val status: Int, val error: String, override val message: String) : Exception(message) {
    /** Only InkLists itself can sign a phone out, never the sign-in page of a hotel's wifi. */
    val signedOut get() = status == 401 && error == "signed_out"
}

class SignedIn(val token: String, val person: Person)

/** The calls of docs/API.md that the phone uses. */
class Api(private val device: String, private val timeoutMs: Int = 15_000) {

    suspend fun login(server: String, name: String, password: String) =
        signedIn(call(server, "login", buildJsonObject { put("name", name); put("password", password); put("kind", "app"); put("device", device) }))

    /** Whose invite this is. */
    suspend fun checkInvite(invite: Invite): String =
        text(call(invite.server, "invite/check", buildJsonObject { put("invite", invite.token) }), "name")

    suspend fun acceptInvite(invite: Invite, password: String) = signedIn(call(invite.server, "invite/accept",
        buildJsonObject { put("invite", invite.token); put("password", password); put("kind", "app"); put("device", device) }))

    suspend fun logout(server: String, token: String) { call(server, "logout", JsonObject(emptyMap()), token) }

    suspend fun sync(server: String, token: String, request: SyncRequest): SyncReply =
        read { json.decodeFromJsonElement(call(server, "sync", json.encodeToJsonElement(request).jsonObject, token)) }

    private fun signedIn(r: JsonObject) = SignedIn(text(r, "token"), read { json.decodeFromJsonElement(r.getValue("person")) })
    private fun text(r: JsonObject, key: String) = read { (r.getValue(key) as JsonPrimitive).contentOrNull!! }
    private inline fun <T> read(work: () -> T): T =
        try { work() } catch (e: Refused) { throw e } catch (e: IllegalArgumentException) { throw strange(200) } catch (e: NoSuchElementException) { throw strange(200) }

    private fun strange(status: Int) = Refused(status, "not_inklists", "Something answered at that address, but it was not InkLists.")

    private suspend fun call(server: String, path: String, body: JsonObject, token: String? = null): JsonObject = withContext(Dispatchers.IO) {
        val status: Int
        val text: String
        try {
            val c = URL("$server/api/v1/$path").openConnection() as HttpURLConnection
            try {
                c.requestMethod = "POST"
                c.connectTimeout = timeoutMs
                c.readTimeout = timeoutMs
                c.instanceFollowRedirects = false // the password and token go to the address the person typed, nowhere else
                c.useCaches = false
                c.doOutput = true
                c.setRequestProperty("Content-Type", "application/json")
                c.setRequestProperty("Accept", "application/json")
                if (token != null) c.setRequestProperty("Authorization", "Bearer $token")
                // Not in streaming mode: that hides what a 401 reply says.
                c.outputStream.use { it.write(body.toString().encodeToByteArray()) }
                status = c.responseCode
                text = (if (status >= 400) c.errorStream else c.inputStream)?.use { it.readBytes().decodeToString() } ?: ""
            } finally { c.disconnect() }
        } catch (e: IOException) {
            throw Refused(0, "no_answer", "Could not reach ${server.substringAfter("://")}. Check the address and your signal.")
        }
        val reply = try { json.parseToJsonElement(text) as? JsonObject } catch (_: IllegalArgumentException) { null } ?: throw strange(status)
        fun field(name: String) = reply[name] as? JsonPrimitive
        if (field("ok")?.booleanOrNull == true && status == 200) return@withContext reply
        throw Refused(status, field("error")?.contentOrNull ?: throw strange(status), field("message")?.contentOrNull ?: "InkLists said no.")
    }
}

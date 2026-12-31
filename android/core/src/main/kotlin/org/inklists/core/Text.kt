package org.inklists.core

import java.net.IDN
import java.net.URL

const val MAX_ITEM = 500
const val MAX_LIST = 80
const val MAX_USERNAME = 40

private val blanks = Regex("[\\p{Cc}\\p{Z}\\u180E]+") // spelled out: \s means different things to PHP, Java and Android

/**
 * The same tidying as `cleanValue` in src/Sync.php, done before an edit is saved: the server drops an edit it
 * refuses, so nothing it would refuse may ever be saved as one. Half an emoji, left by a cut-off paste, gets a stand-in.
 */
fun tidy(text: String): String {
    val whole = StringBuilder(text.length)
    var i = 0
    while (i < text.length) {
        val c = text[i]
        if (c.isHighSurrogate() && i + 1 < text.length && text[i + 1].isLowSurrogate()) {
            whole.append(c).append(text[++i])
        } else {
            whole.append(if (c.isSurrogate()) '\uFFFD' else c)
        }
        i++
    }
    return blanks.replace(whole, " ").trim(' ')
}

/** Characters the way the server counts them: an emoji is one. */
fun lengthOf(text: String) = text.codePointCount(0, text.length)

class BadAddress(message: String) : Exception(message)

/**
 * What the person typed, as `https://host` or `https://host:port`. Anything after the host is dropped, so a copied
 * page address works. Plain http is only for a test server on this computer, and only when [allowLocalHttp].
 */
fun serverAddress(typed: String, allowLocalHttp: Boolean = false): String {
    val t = typed.trim()
    if (t.isEmpty()) throw BadAddress("Type the address of your InkLists server.")
    val wrong = "That does not look like an address. It should be like lists.example.com"
    val url = try { URL(if ("://" in t) t else "https://$t") } catch (_: Exception) { throw BadAddress(wrong) }
    if (url.userInfo != null) throw BadAddress(wrong)
    val host = try { IDN.toASCII(url.host, IDN.USE_STD3_ASCII_RULES).lowercase() } catch (_: Exception) { throw BadAddress(wrong) }
    if (host.isEmpty() || host.startsWith('.') || host.length > 253) throw BadAddress(wrong)
    val local = allowLocalHttp && host in setOf("localhost", "127.0.0.1", "10.0.2.2")
    if (url.protocol != "https" && !(url.protocol == "http" && local)) throw BadAddress("The address must start with https://")
    if (url.port == 0 || url.port > 65535) throw BadAddress(wrong)
    return "${url.protocol}://$host" + if (url.port == -1 || url.port == url.defaultPort) "" else ":${url.port}"
}

class Invite(val server: String, val token: String) {
    /** The link to send, as the web app makes it. [inviteLink] reads it back. */
    val link get() = "$server/#invite=$token"
}

/** An invite link: `https://lists.example.com/#invite=<token>`. */
fun inviteLink(typed: String, allowLocalHttp: Boolean = false): Invite {
    val token = typed.substringAfter("#invite=", "").trim()
    if (!Regex("[0-9A-Za-z_-]{8,200}").matches(token)) throw BadAddress("That is not a whole invite link. Copy all of it and try again.")
    return Invite(serverAddress(typed.substringBefore("#invite="), allowLocalHttp), token)
}

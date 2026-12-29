package org.inklists.core

import org.junit.Assert.*
import org.junit.Test

class TextTest {
    @Test fun `tidies text exactly as the server does`() {
        assertEquals("Bread and butter 🧈", tidy("  Bread\n and \u0000 butter 🧈 "))
        assertEquals("Cake \uFFFD", tidy("Cake \ud83c"))
        assertEquals("\uFFFDCake", tidy("\udf82Cake"))
        assertEquals("a b", tidy("a\u00A0\u180E\u2003\u2028\u3000\t\u0085b"))
        assertEquals("", tidy(" \u00A0\n"))
        assertEquals(1, lengthOf("🧈"))
    }

    private fun bad(typed: String, local: Boolean = false) = assertThrows(typed, BadAddress::class.java) { serverAddress(typed, local) }

    @Test fun `understands the address people type`() {
        for (t in listOf("lists.example.com", " Lists.Example.com/ ", "https://lists.example.com/#/list/abc", "https://lists.example.com:443"))
            assertEquals("https://lists.example.com", serverAddress(t))
        assertEquals("https://lists.example.com:8443", serverAddress("lists.example.com:8443"))
        for (t in listOf("", "http://lists.example.com", "ftp://lists.example.com", "two words", "https://", "https://me:pw@lists.example.com", "https://lists.example.com@evil.example", "a:99999999")) bad(t)
    }

    @Test fun `plain http only for a test server on this computer, only in debug builds`() {
        assertEquals("http://10.0.2.2:8080", serverAddress("http://10.0.2.2:8080", true))
        bad("http://10.0.2.2:8080")
        bad("http://lists.example.com", true)
        bad("http://10.0.2.2.example.com", true)
    }

    @Test fun `takes an invite link apart`() {
        val i = inviteLink(" https://lists.example.com/#invite=0123456789abcdef ")
        assertEquals("https://lists.example.com", i.server); assertEquals("0123456789abcdef", i.token)
        for (t in listOf("https://lists.example.com/", "https://lists.example.com/#invite=", "https://lists.example.com/#invite=ab cd1234567"))
            assertThrows(BadAddress::class.java) { inviteLink(t) }
    }
}

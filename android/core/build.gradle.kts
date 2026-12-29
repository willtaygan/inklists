plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.json)
}
kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }
java { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
dependencies {
    api(libs.coroutines.core)
    api(libs.json)
    testImplementation(libs.junit)
}
tasks.test {
    // The server changes without Gradle knowing, so never reuse an old result.
    outputs.upToDateWhen { false }
    testLogging { events("failed"); showStandardStreams = true; exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}

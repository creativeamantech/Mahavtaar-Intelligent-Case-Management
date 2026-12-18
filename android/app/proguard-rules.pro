# Keep Retrofit / Moshi models and API interfaces
-keepattributes Signature, *Annotation*
-keep class com.mahavtaar.casemanager.data.remote.** { *; }
-keep class com.mahavtaar.casemanager.domain.model.** { *; }
-dontwarn okhttp3.**
-dontwarn okio.**

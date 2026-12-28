package io.github.smartdengc.devferry

import com.google.gson.*
import java.util.UUID

internal val gson = Gson()
internal const val MAX_FRAME = 2 * 1024 * 1024
internal const val MAX_SESSION = 768 * 1024
internal fun uuid() = UUID.randomUUID().toString()
internal fun json(vararg pairs: Pair<String, Any?>) = JsonObject().apply {
    pairs.forEach { (k, v) -> add(k, if (v is JsonElement) v else gson.toJsonTree(v)) }
}
internal fun bytes(v: JsonElement) = v.toString().toByteArray(Charsets.UTF_8).size
internal fun fields(v: JsonElement?, vararg allowed: String): JsonObject {
    require(v != null && v.isJsonObject && v.asJsonObject.keySet().all { it in allowed })
    return v.asJsonObject
}
internal fun text(v: JsonElement?, max: Int = 128): String {
    require(v != null && v.isJsonPrimitive && v.asJsonPrimitive.isString)
    return v.asString.also { require(it.isNotBlank() && it.length <= max) }
}
internal fun id(v: JsonElement?) = text(v).also { require(it.matches(Regex("[A-Za-z0-9_-]{1,128}"))) }
internal fun integer(v: JsonElement?, max: Int): Int {
    require(v != null && v.isJsonPrimitive && v.asJsonPrimitive.isNumber)
    return v.asString.toIntOrNull()?.also { require(it in 1..max) } ?: error("Invalid number")
}
internal fun array(v: JsonElement?): JsonArray {require(v != null && v.isJsonArray);return v.asJsonArray}
internal fun bool(v: JsonElement?) = v != null && v.isJsonPrimitive && v.asJsonPrimitive.isBoolean && v.asBoolean
internal fun validSelection(v: JsonElement?): JsonObject {
    val p=fields(v,"path","text","language")
    return json("path" to text(p["path"],1024),"text" to text(p["text"],128*1024)).apply {
        if(p.has("language")) addProperty("language",text(p["language"],128))
    }
}

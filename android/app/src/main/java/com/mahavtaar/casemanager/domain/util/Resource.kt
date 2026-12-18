package com.mahavtaar.casemanager.domain.util

sealed interface Resource<out T> {
    data object Loading : Resource<Nothing>
    data class Success<T>(val data: T) : Resource<T>
    data class Error(val message: String, val isUnauthorized: Boolean = false) : Resource<Nothing>
}

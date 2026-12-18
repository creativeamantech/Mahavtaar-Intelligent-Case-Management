package com.mahavtaar.casemanager.di

import android.content.Context
import androidx.room.Room
import com.mahavtaar.casemanager.BuildConfig
import com.mahavtaar.casemanager.data.local.AppDatabase
import com.mahavtaar.casemanager.data.local.CaseCacheDao
import com.mahavtaar.casemanager.data.remote.AuthInterceptor
import com.mahavtaar.casemanager.data.remote.MahavtaarApiService
import com.mahavtaar.casemanager.data.repository.AuthRepositoryImpl
import com.mahavtaar.casemanager.data.repository.CaseRepositoryImpl
import com.mahavtaar.casemanager.data.repository.DashboardRepositoryImpl
import com.mahavtaar.casemanager.data.repository.WorkflowRepositoryImpl
import com.mahavtaar.casemanager.domain.repository.AuthRepository
import com.mahavtaar.casemanager.domain.repository.CaseRepository
import com.mahavtaar.casemanager.domain.repository.DashboardRepository
import com.mahavtaar.casemanager.domain.repository.WorkflowRepository
import com.squareup.moshi.Moshi
import com.squareup.moshi.kotlin.reflect.KotlinJsonAdapterFactory
import dagger.Binds
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import okhttp3.OkHttpClient
import okhttp3.logging.HttpLoggingInterceptor
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import java.util.concurrent.TimeUnit
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
object NetworkModule {

    @Provides
    @Singleton
    fun provideMoshi(): Moshi = Moshi.Builder()
        .addLast(KotlinJsonAdapterFactory())
        .build()

    @Provides
    @Singleton
    fun provideOkHttpClient(authInterceptor: AuthInterceptor): OkHttpClient {
        val builder = OkHttpClient.Builder()
            .addInterceptor(authInterceptor)
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)

        if (BuildConfig.DEBUG) {
            val logging = HttpLoggingInterceptor().apply {
                level = HttpLoggingInterceptor.Level.BASIC
            }
            builder.addInterceptor(logging)
        }
        return builder.build()
    }

    @Provides
    @Singleton
    fun provideRetrofit(okHttpClient: OkHttpClient, moshi: Moshi): Retrofit = Retrofit.Builder()
        .baseUrl(BuildConfig.API_BASE_URL)
        .client(okHttpClient)
        .addConverterFactory(MoshiConverterFactory.create(moshi))
        .build()

    @Provides
    @Singleton
    fun provideApiService(retrofit: Retrofit): MahavtaarApiService =
        retrofit.create(MahavtaarApiService::class.java)
}

@Module
@InstallIn(SingletonComponent::class)
object DatabaseModule {

    @Provides
    @Singleton
    fun provideDatabase(@ApplicationContext context: Context): AppDatabase = Room.databaseBuilder(
        context,
        AppDatabase::class.java,
        "mahavtaar_case_cache.db"
    )
        .fallbackToDestructiveMigration()
        .build()

    @Provides
    fun provideCaseCacheDao(db: AppDatabase): CaseCacheDao = db.caseCacheDao()
}

@Module
@InstallIn(SingletonComponent::class)
abstract class RepositoryModule {

    @Binds
    @Singleton
    abstract fun bindAuthRepository(impl: AuthRepositoryImpl): AuthRepository

    @Binds
    @Singleton
    abstract fun bindDashboardRepository(impl: DashboardRepositoryImpl): DashboardRepository

    @Binds
    @Singleton
    abstract fun bindCaseRepository(impl: CaseRepositoryImpl): CaseRepository

    @Binds
    @Singleton
    abstract fun bindWorkflowRepository(impl: WorkflowRepositoryImpl): WorkflowRepository
}

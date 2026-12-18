package com.mahavtaar.casemanager

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.mahavtaar.casemanager.ui.navigation.AppNavHost
import com.mahavtaar.casemanager.ui.theme.MahavtaarTheme
import dagger.hilt.android.AndroidEntryPoint

@AndroidEntryPoint
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MahavtaarTheme {
                AppNavHost()
            }
        }
    }
}

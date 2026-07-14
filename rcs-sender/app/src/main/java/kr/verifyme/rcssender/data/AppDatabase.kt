package kr.verifyme.rcssender.data

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.TypeConverter
import androidx.room.TypeConverters

class DateConverters {
    @TypeConverter fun fromLong(value: Long?): java.util.Date? = value?.let { java.util.Date(it) }
    @TypeConverter fun toLong(date: java.util.Date?): Long? = date?.time
}

@Database(entities = [SendJobEntity::class], version = 1, exportSchema = false)
@TypeConverters(DateConverters::class)
abstract class AppDatabase : RoomDatabase() {
    abstract fun sendJobDao(): SendJobDao

    companion object {
        @Volatile private var INSTANCE: AppDatabase? = null
        fun getInstance(context: Context): AppDatabase =
            INSTANCE ?: synchronized(this) {
                Room.databaseBuilder(context.applicationContext, AppDatabase::class.java, "rcs_sender.db")
                    .fallbackToDestructiveMigration()
                    .build().also { INSTANCE = it }
            }
    }
}

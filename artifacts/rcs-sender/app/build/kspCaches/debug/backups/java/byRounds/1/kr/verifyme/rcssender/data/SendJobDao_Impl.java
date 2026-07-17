package kr.verifyme.rcssender.data;

import android.database.Cursor;
import android.os.CancellationSignal;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.room.CoroutinesRoom;
import androidx.room.EntityDeletionOrUpdateAdapter;
import androidx.room.EntityInsertionAdapter;
import androidx.room.RoomDatabase;
import androidx.room.RoomSQLiteQuery;
import androidx.room.SharedSQLiteStatement;
import androidx.room.util.CursorUtil;
import androidx.room.util.DBUtil;
import androidx.sqlite.db.SupportSQLiteStatement;
import java.lang.Class;
import java.lang.Exception;
import java.lang.IllegalStateException;
import java.lang.Integer;
import java.lang.Long;
import java.lang.Object;
import java.lang.Override;
import java.lang.String;
import java.lang.SuppressWarnings;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.List;
import java.util.concurrent.Callable;
import javax.annotation.processing.Generated;
import kotlin.Unit;
import kotlin.coroutines.Continuation;
import kotlinx.coroutines.flow.Flow;

@Generated("androidx.room.RoomProcessor")
@SuppressWarnings({"unchecked", "deprecation"})
public final class SendJobDao_Impl implements SendJobDao {
  private final RoomDatabase __db;

  private final EntityInsertionAdapter<SendJobEntity> __insertionAdapterOfSendJobEntity;

  private final DateConverters __dateConverters = new DateConverters();

  private final EntityInsertionAdapter<SendJobEntity> __insertionAdapterOfSendJobEntity_1;

  private final EntityDeletionOrUpdateAdapter<SendJobEntity> __updateAdapterOfSendJobEntity;

  private final SharedSQLiteStatement __preparedStmtOfUpdateStatus;

  private final SharedSQLiteStatement __preparedStmtOfDeleteOlderThan;

  private final SharedSQLiteStatement __preparedStmtOfResetSendingToQueued;

  public SendJobDao_Impl(@NonNull final RoomDatabase __db) {
    this.__db = __db;
    this.__insertionAdapterOfSendJobEntity = new EntityInsertionAdapter<SendJobEntity>(__db) {
      @Override
      @NonNull
      protected String createQuery() {
        return "INSERT OR REPLACE INTO `send_jobs` (`jobId`,`recipient`,`message`,`priority`,`source`,`localStatus`,`sendType`,`errorMessage`,`createdAt`,`sentAt`) VALUES (?,?,?,?,?,?,?,?,?,?)";
      }

      @Override
      protected void bind(@NonNull final SupportSQLiteStatement statement,
          @NonNull final SendJobEntity entity) {
        statement.bindString(1, entity.getJobId());
        statement.bindString(2, entity.getRecipient());
        statement.bindString(3, entity.getMessage());
        statement.bindString(4, entity.getPriority());
        if (entity.getSource() == null) {
          statement.bindNull(5);
        } else {
          statement.bindString(5, entity.getSource());
        }
        statement.bindString(6, entity.getLocalStatus());
        if (entity.getSendType() == null) {
          statement.bindNull(7);
        } else {
          statement.bindString(7, entity.getSendType());
        }
        if (entity.getErrorMessage() == null) {
          statement.bindNull(8);
        } else {
          statement.bindString(8, entity.getErrorMessage());
        }
        final Long _tmp = __dateConverters.toLong(entity.getCreatedAt());
        if (_tmp == null) {
          statement.bindNull(9);
        } else {
          statement.bindLong(9, _tmp);
        }
        final Long _tmp_1 = __dateConverters.toLong(entity.getSentAt());
        if (_tmp_1 == null) {
          statement.bindNull(10);
        } else {
          statement.bindLong(10, _tmp_1);
        }
      }
    };
    this.__insertionAdapterOfSendJobEntity_1 = new EntityInsertionAdapter<SendJobEntity>(__db) {
      @Override
      @NonNull
      protected String createQuery() {
        return "INSERT OR IGNORE INTO `send_jobs` (`jobId`,`recipient`,`message`,`priority`,`source`,`localStatus`,`sendType`,`errorMessage`,`createdAt`,`sentAt`) VALUES (?,?,?,?,?,?,?,?,?,?)";
      }

      @Override
      protected void bind(@NonNull final SupportSQLiteStatement statement,
          @NonNull final SendJobEntity entity) {
        statement.bindString(1, entity.getJobId());
        statement.bindString(2, entity.getRecipient());
        statement.bindString(3, entity.getMessage());
        statement.bindString(4, entity.getPriority());
        if (entity.getSource() == null) {
          statement.bindNull(5);
        } else {
          statement.bindString(5, entity.getSource());
        }
        statement.bindString(6, entity.getLocalStatus());
        if (entity.getSendType() == null) {
          statement.bindNull(7);
        } else {
          statement.bindString(7, entity.getSendType());
        }
        if (entity.getErrorMessage() == null) {
          statement.bindNull(8);
        } else {
          statement.bindString(8, entity.getErrorMessage());
        }
        final Long _tmp = __dateConverters.toLong(entity.getCreatedAt());
        if (_tmp == null) {
          statement.bindNull(9);
        } else {
          statement.bindLong(9, _tmp);
        }
        final Long _tmp_1 = __dateConverters.toLong(entity.getSentAt());
        if (_tmp_1 == null) {
          statement.bindNull(10);
        } else {
          statement.bindLong(10, _tmp_1);
        }
      }
    };
    this.__updateAdapterOfSendJobEntity = new EntityDeletionOrUpdateAdapter<SendJobEntity>(__db) {
      @Override
      @NonNull
      protected String createQuery() {
        return "UPDATE OR ABORT `send_jobs` SET `jobId` = ?,`recipient` = ?,`message` = ?,`priority` = ?,`source` = ?,`localStatus` = ?,`sendType` = ?,`errorMessage` = ?,`createdAt` = ?,`sentAt` = ? WHERE `jobId` = ?";
      }

      @Override
      protected void bind(@NonNull final SupportSQLiteStatement statement,
          @NonNull final SendJobEntity entity) {
        statement.bindString(1, entity.getJobId());
        statement.bindString(2, entity.getRecipient());
        statement.bindString(3, entity.getMessage());
        statement.bindString(4, entity.getPriority());
        if (entity.getSource() == null) {
          statement.bindNull(5);
        } else {
          statement.bindString(5, entity.getSource());
        }
        statement.bindString(6, entity.getLocalStatus());
        if (entity.getSendType() == null) {
          statement.bindNull(7);
        } else {
          statement.bindString(7, entity.getSendType());
        }
        if (entity.getErrorMessage() == null) {
          statement.bindNull(8);
        } else {
          statement.bindString(8, entity.getErrorMessage());
        }
        final Long _tmp = __dateConverters.toLong(entity.getCreatedAt());
        if (_tmp == null) {
          statement.bindNull(9);
        } else {
          statement.bindLong(9, _tmp);
        }
        final Long _tmp_1 = __dateConverters.toLong(entity.getSentAt());
        if (_tmp_1 == null) {
          statement.bindNull(10);
        } else {
          statement.bindLong(10, _tmp_1);
        }
        statement.bindString(11, entity.getJobId());
      }
    };
    this.__preparedStmtOfUpdateStatus = new SharedSQLiteStatement(__db) {
      @Override
      @NonNull
      public String createQuery() {
        final String _query = "UPDATE send_jobs SET localStatus = ?, sendType = ?, errorMessage = ?, sentAt = ? WHERE jobId = ?";
        return _query;
      }
    };
    this.__preparedStmtOfDeleteOlderThan = new SharedSQLiteStatement(__db) {
      @Override
      @NonNull
      public String createQuery() {
        final String _query = "DELETE FROM send_jobs WHERE createdAt < ?";
        return _query;
      }
    };
    this.__preparedStmtOfResetSendingToQueued = new SharedSQLiteStatement(__db) {
      @Override
      @NonNull
      public String createQuery() {
        final String _query = "UPDATE send_jobs SET localStatus = 'queued' WHERE localStatus = 'sending'";
        return _query;
      }
    };
  }

  @Override
  public Object insert(final SendJobEntity job, final Continuation<? super Unit> $completion) {
    return CoroutinesRoom.execute(__db, true, new Callable<Unit>() {
      @Override
      @NonNull
      public Unit call() throws Exception {
        __db.beginTransaction();
        try {
          __insertionAdapterOfSendJobEntity.insert(job);
          __db.setTransactionSuccessful();
          return Unit.INSTANCE;
        } finally {
          __db.endTransaction();
        }
      }
    }, $completion);
  }

  @Override
  public Object insertIfAbsent(final SendJobEntity job,
      final Continuation<? super Unit> $completion) {
    return CoroutinesRoom.execute(__db, true, new Callable<Unit>() {
      @Override
      @NonNull
      public Unit call() throws Exception {
        __db.beginTransaction();
        try {
          __insertionAdapterOfSendJobEntity_1.insert(job);
          __db.setTransactionSuccessful();
          return Unit.INSTANCE;
        } finally {
          __db.endTransaction();
        }
      }
    }, $completion);
  }

  @Override
  public Object update(final SendJobEntity job, final Continuation<? super Unit> $completion) {
    return CoroutinesRoom.execute(__db, true, new Callable<Unit>() {
      @Override
      @NonNull
      public Unit call() throws Exception {
        __db.beginTransaction();
        try {
          __updateAdapterOfSendJobEntity.handle(job);
          __db.setTransactionSuccessful();
          return Unit.INSTANCE;
        } finally {
          __db.endTransaction();
        }
      }
    }, $completion);
  }

  @Override
  public Object updateStatus(final String jobId, final String status, final String sendType,
      final String errorMessage, final Date sentAt, final Continuation<? super Unit> $completion) {
    return CoroutinesRoom.execute(__db, true, new Callable<Unit>() {
      @Override
      @NonNull
      public Unit call() throws Exception {
        final SupportSQLiteStatement _stmt = __preparedStmtOfUpdateStatus.acquire();
        int _argIndex = 1;
        _stmt.bindString(_argIndex, status);
        _argIndex = 2;
        if (sendType == null) {
          _stmt.bindNull(_argIndex);
        } else {
          _stmt.bindString(_argIndex, sendType);
        }
        _argIndex = 3;
        if (errorMessage == null) {
          _stmt.bindNull(_argIndex);
        } else {
          _stmt.bindString(_argIndex, errorMessage);
        }
        _argIndex = 4;
        final Long _tmp = __dateConverters.toLong(sentAt);
        if (_tmp == null) {
          _stmt.bindNull(_argIndex);
        } else {
          _stmt.bindLong(_argIndex, _tmp);
        }
        _argIndex = 5;
        _stmt.bindString(_argIndex, jobId);
        try {
          __db.beginTransaction();
          try {
            _stmt.executeUpdateDelete();
            __db.setTransactionSuccessful();
            return Unit.INSTANCE;
          } finally {
            __db.endTransaction();
          }
        } finally {
          __preparedStmtOfUpdateStatus.release(_stmt);
        }
      }
    }, $completion);
  }

  @Override
  public Object deleteOlderThan(final Date cutoff,
      final Continuation<? super Integer> $completion) {
    return CoroutinesRoom.execute(__db, true, new Callable<Integer>() {
      @Override
      @NonNull
      public Integer call() throws Exception {
        final SupportSQLiteStatement _stmt = __preparedStmtOfDeleteOlderThan.acquire();
        int _argIndex = 1;
        final Long _tmp = __dateConverters.toLong(cutoff);
        if (_tmp == null) {
          _stmt.bindNull(_argIndex);
        } else {
          _stmt.bindLong(_argIndex, _tmp);
        }
        try {
          __db.beginTransaction();
          try {
            final Integer _result = _stmt.executeUpdateDelete();
            __db.setTransactionSuccessful();
            return _result;
          } finally {
            __db.endTransaction();
          }
        } finally {
          __preparedStmtOfDeleteOlderThan.release(_stmt);
        }
      }
    }, $completion);
  }

  @Override
  public Object resetSendingToQueued(final Continuation<? super Integer> $completion) {
    return CoroutinesRoom.execute(__db, true, new Callable<Integer>() {
      @Override
      @NonNull
      public Integer call() throws Exception {
        final SupportSQLiteStatement _stmt = __preparedStmtOfResetSendingToQueued.acquire();
        try {
          __db.beginTransaction();
          try {
            final Integer _result = _stmt.executeUpdateDelete();
            __db.setTransactionSuccessful();
            return _result;
          } finally {
            __db.endTransaction();
          }
        } finally {
          __preparedStmtOfResetSendingToQueued.release(_stmt);
        }
      }
    }, $completion);
  }

  @Override
  public Flow<List<SendJobEntity>> observeAll() {
    final String _sql = "\n"
            + "        SELECT * FROM send_jobs\n"
            + "        ORDER BY\n"
            + "          CASE WHEN localStatus = 'failed' THEN 0 ELSE 1 END ASC,\n"
            + "          createdAt DESC\n"
            + "        LIMIT 300\n"
            + "    ";
    final RoomSQLiteQuery _statement = RoomSQLiteQuery.acquire(_sql, 0);
    return CoroutinesRoom.createFlow(__db, false, new String[] {"send_jobs"}, new Callable<List<SendJobEntity>>() {
      @Override
      @NonNull
      public List<SendJobEntity> call() throws Exception {
        final Cursor _cursor = DBUtil.query(__db, _statement, false, null);
        try {
          final int _cursorIndexOfJobId = CursorUtil.getColumnIndexOrThrow(_cursor, "jobId");
          final int _cursorIndexOfRecipient = CursorUtil.getColumnIndexOrThrow(_cursor, "recipient");
          final int _cursorIndexOfMessage = CursorUtil.getColumnIndexOrThrow(_cursor, "message");
          final int _cursorIndexOfPriority = CursorUtil.getColumnIndexOrThrow(_cursor, "priority");
          final int _cursorIndexOfSource = CursorUtil.getColumnIndexOrThrow(_cursor, "source");
          final int _cursorIndexOfLocalStatus = CursorUtil.getColumnIndexOrThrow(_cursor, "localStatus");
          final int _cursorIndexOfSendType = CursorUtil.getColumnIndexOrThrow(_cursor, "sendType");
          final int _cursorIndexOfErrorMessage = CursorUtil.getColumnIndexOrThrow(_cursor, "errorMessage");
          final int _cursorIndexOfCreatedAt = CursorUtil.getColumnIndexOrThrow(_cursor, "createdAt");
          final int _cursorIndexOfSentAt = CursorUtil.getColumnIndexOrThrow(_cursor, "sentAt");
          final List<SendJobEntity> _result = new ArrayList<SendJobEntity>(_cursor.getCount());
          while (_cursor.moveToNext()) {
            final SendJobEntity _item;
            final String _tmpJobId;
            _tmpJobId = _cursor.getString(_cursorIndexOfJobId);
            final String _tmpRecipient;
            _tmpRecipient = _cursor.getString(_cursorIndexOfRecipient);
            final String _tmpMessage;
            _tmpMessage = _cursor.getString(_cursorIndexOfMessage);
            final String _tmpPriority;
            _tmpPriority = _cursor.getString(_cursorIndexOfPriority);
            final String _tmpSource;
            if (_cursor.isNull(_cursorIndexOfSource)) {
              _tmpSource = null;
            } else {
              _tmpSource = _cursor.getString(_cursorIndexOfSource);
            }
            final String _tmpLocalStatus;
            _tmpLocalStatus = _cursor.getString(_cursorIndexOfLocalStatus);
            final String _tmpSendType;
            if (_cursor.isNull(_cursorIndexOfSendType)) {
              _tmpSendType = null;
            } else {
              _tmpSendType = _cursor.getString(_cursorIndexOfSendType);
            }
            final String _tmpErrorMessage;
            if (_cursor.isNull(_cursorIndexOfErrorMessage)) {
              _tmpErrorMessage = null;
            } else {
              _tmpErrorMessage = _cursor.getString(_cursorIndexOfErrorMessage);
            }
            final Date _tmpCreatedAt;
            final Long _tmp;
            if (_cursor.isNull(_cursorIndexOfCreatedAt)) {
              _tmp = null;
            } else {
              _tmp = _cursor.getLong(_cursorIndexOfCreatedAt);
            }
            final Date _tmp_1 = __dateConverters.fromLong(_tmp);
            if (_tmp_1 == null) {
              throw new IllegalStateException("Expected NON-NULL 'java.util.Date', but it was NULL.");
            } else {
              _tmpCreatedAt = _tmp_1;
            }
            final Date _tmpSentAt;
            final Long _tmp_2;
            if (_cursor.isNull(_cursorIndexOfSentAt)) {
              _tmp_2 = null;
            } else {
              _tmp_2 = _cursor.getLong(_cursorIndexOfSentAt);
            }
            _tmpSentAt = __dateConverters.fromLong(_tmp_2);
            _item = new SendJobEntity(_tmpJobId,_tmpRecipient,_tmpMessage,_tmpPriority,_tmpSource,_tmpLocalStatus,_tmpSendType,_tmpErrorMessage,_tmpCreatedAt,_tmpSentAt);
            _result.add(_item);
          }
          return _result;
        } finally {
          _cursor.close();
        }
      }

      @Override
      protected void finalize() {
        _statement.release();
      }
    });
  }

  @Override
  public Object getAll(final Continuation<? super List<SendJobEntity>> $completion) {
    final String _sql = "\n"
            + "        SELECT * FROM send_jobs\n"
            + "        ORDER BY\n"
            + "          CASE WHEN localStatus = 'failed' THEN 0 ELSE 1 END ASC,\n"
            + "          createdAt DESC\n"
            + "        LIMIT 300\n"
            + "    ";
    final RoomSQLiteQuery _statement = RoomSQLiteQuery.acquire(_sql, 0);
    final CancellationSignal _cancellationSignal = DBUtil.createCancellationSignal();
    return CoroutinesRoom.execute(__db, false, _cancellationSignal, new Callable<List<SendJobEntity>>() {
      @Override
      @NonNull
      public List<SendJobEntity> call() throws Exception {
        final Cursor _cursor = DBUtil.query(__db, _statement, false, null);
        try {
          final int _cursorIndexOfJobId = CursorUtil.getColumnIndexOrThrow(_cursor, "jobId");
          final int _cursorIndexOfRecipient = CursorUtil.getColumnIndexOrThrow(_cursor, "recipient");
          final int _cursorIndexOfMessage = CursorUtil.getColumnIndexOrThrow(_cursor, "message");
          final int _cursorIndexOfPriority = CursorUtil.getColumnIndexOrThrow(_cursor, "priority");
          final int _cursorIndexOfSource = CursorUtil.getColumnIndexOrThrow(_cursor, "source");
          final int _cursorIndexOfLocalStatus = CursorUtil.getColumnIndexOrThrow(_cursor, "localStatus");
          final int _cursorIndexOfSendType = CursorUtil.getColumnIndexOrThrow(_cursor, "sendType");
          final int _cursorIndexOfErrorMessage = CursorUtil.getColumnIndexOrThrow(_cursor, "errorMessage");
          final int _cursorIndexOfCreatedAt = CursorUtil.getColumnIndexOrThrow(_cursor, "createdAt");
          final int _cursorIndexOfSentAt = CursorUtil.getColumnIndexOrThrow(_cursor, "sentAt");
          final List<SendJobEntity> _result = new ArrayList<SendJobEntity>(_cursor.getCount());
          while (_cursor.moveToNext()) {
            final SendJobEntity _item;
            final String _tmpJobId;
            _tmpJobId = _cursor.getString(_cursorIndexOfJobId);
            final String _tmpRecipient;
            _tmpRecipient = _cursor.getString(_cursorIndexOfRecipient);
            final String _tmpMessage;
            _tmpMessage = _cursor.getString(_cursorIndexOfMessage);
            final String _tmpPriority;
            _tmpPriority = _cursor.getString(_cursorIndexOfPriority);
            final String _tmpSource;
            if (_cursor.isNull(_cursorIndexOfSource)) {
              _tmpSource = null;
            } else {
              _tmpSource = _cursor.getString(_cursorIndexOfSource);
            }
            final String _tmpLocalStatus;
            _tmpLocalStatus = _cursor.getString(_cursorIndexOfLocalStatus);
            final String _tmpSendType;
            if (_cursor.isNull(_cursorIndexOfSendType)) {
              _tmpSendType = null;
            } else {
              _tmpSendType = _cursor.getString(_cursorIndexOfSendType);
            }
            final String _tmpErrorMessage;
            if (_cursor.isNull(_cursorIndexOfErrorMessage)) {
              _tmpErrorMessage = null;
            } else {
              _tmpErrorMessage = _cursor.getString(_cursorIndexOfErrorMessage);
            }
            final Date _tmpCreatedAt;
            final Long _tmp;
            if (_cursor.isNull(_cursorIndexOfCreatedAt)) {
              _tmp = null;
            } else {
              _tmp = _cursor.getLong(_cursorIndexOfCreatedAt);
            }
            final Date _tmp_1 = __dateConverters.fromLong(_tmp);
            if (_tmp_1 == null) {
              throw new IllegalStateException("Expected NON-NULL 'java.util.Date', but it was NULL.");
            } else {
              _tmpCreatedAt = _tmp_1;
            }
            final Date _tmpSentAt;
            final Long _tmp_2;
            if (_cursor.isNull(_cursorIndexOfSentAt)) {
              _tmp_2 = null;
            } else {
              _tmp_2 = _cursor.getLong(_cursorIndexOfSentAt);
            }
            _tmpSentAt = __dateConverters.fromLong(_tmp_2);
            _item = new SendJobEntity(_tmpJobId,_tmpRecipient,_tmpMessage,_tmpPriority,_tmpSource,_tmpLocalStatus,_tmpSendType,_tmpErrorMessage,_tmpCreatedAt,_tmpSentAt);
            _result.add(_item);
          }
          return _result;
        } finally {
          _cursor.close();
          _statement.release();
        }
      }
    }, $completion);
  }

  @Override
  public Object getByJobId(final String jobId,
      final Continuation<? super SendJobEntity> $completion) {
    final String _sql = "SELECT * FROM send_jobs WHERE jobId = ? LIMIT 1";
    final RoomSQLiteQuery _statement = RoomSQLiteQuery.acquire(_sql, 1);
    int _argIndex = 1;
    _statement.bindString(_argIndex, jobId);
    final CancellationSignal _cancellationSignal = DBUtil.createCancellationSignal();
    return CoroutinesRoom.execute(__db, false, _cancellationSignal, new Callable<SendJobEntity>() {
      @Override
      @Nullable
      public SendJobEntity call() throws Exception {
        final Cursor _cursor = DBUtil.query(__db, _statement, false, null);
        try {
          final int _cursorIndexOfJobId = CursorUtil.getColumnIndexOrThrow(_cursor, "jobId");
          final int _cursorIndexOfRecipient = CursorUtil.getColumnIndexOrThrow(_cursor, "recipient");
          final int _cursorIndexOfMessage = CursorUtil.getColumnIndexOrThrow(_cursor, "message");
          final int _cursorIndexOfPriority = CursorUtil.getColumnIndexOrThrow(_cursor, "priority");
          final int _cursorIndexOfSource = CursorUtil.getColumnIndexOrThrow(_cursor, "source");
          final int _cursorIndexOfLocalStatus = CursorUtil.getColumnIndexOrThrow(_cursor, "localStatus");
          final int _cursorIndexOfSendType = CursorUtil.getColumnIndexOrThrow(_cursor, "sendType");
          final int _cursorIndexOfErrorMessage = CursorUtil.getColumnIndexOrThrow(_cursor, "errorMessage");
          final int _cursorIndexOfCreatedAt = CursorUtil.getColumnIndexOrThrow(_cursor, "createdAt");
          final int _cursorIndexOfSentAt = CursorUtil.getColumnIndexOrThrow(_cursor, "sentAt");
          final SendJobEntity _result;
          if (_cursor.moveToFirst()) {
            final String _tmpJobId;
            _tmpJobId = _cursor.getString(_cursorIndexOfJobId);
            final String _tmpRecipient;
            _tmpRecipient = _cursor.getString(_cursorIndexOfRecipient);
            final String _tmpMessage;
            _tmpMessage = _cursor.getString(_cursorIndexOfMessage);
            final String _tmpPriority;
            _tmpPriority = _cursor.getString(_cursorIndexOfPriority);
            final String _tmpSource;
            if (_cursor.isNull(_cursorIndexOfSource)) {
              _tmpSource = null;
            } else {
              _tmpSource = _cursor.getString(_cursorIndexOfSource);
            }
            final String _tmpLocalStatus;
            _tmpLocalStatus = _cursor.getString(_cursorIndexOfLocalStatus);
            final String _tmpSendType;
            if (_cursor.isNull(_cursorIndexOfSendType)) {
              _tmpSendType = null;
            } else {
              _tmpSendType = _cursor.getString(_cursorIndexOfSendType);
            }
            final String _tmpErrorMessage;
            if (_cursor.isNull(_cursorIndexOfErrorMessage)) {
              _tmpErrorMessage = null;
            } else {
              _tmpErrorMessage = _cursor.getString(_cursorIndexOfErrorMessage);
            }
            final Date _tmpCreatedAt;
            final Long _tmp;
            if (_cursor.isNull(_cursorIndexOfCreatedAt)) {
              _tmp = null;
            } else {
              _tmp = _cursor.getLong(_cursorIndexOfCreatedAt);
            }
            final Date _tmp_1 = __dateConverters.fromLong(_tmp);
            if (_tmp_1 == null) {
              throw new IllegalStateException("Expected NON-NULL 'java.util.Date', but it was NULL.");
            } else {
              _tmpCreatedAt = _tmp_1;
            }
            final Date _tmpSentAt;
            final Long _tmp_2;
            if (_cursor.isNull(_cursorIndexOfSentAt)) {
              _tmp_2 = null;
            } else {
              _tmp_2 = _cursor.getLong(_cursorIndexOfSentAt);
            }
            _tmpSentAt = __dateConverters.fromLong(_tmp_2);
            _result = new SendJobEntity(_tmpJobId,_tmpRecipient,_tmpMessage,_tmpPriority,_tmpSource,_tmpLocalStatus,_tmpSendType,_tmpErrorMessage,_tmpCreatedAt,_tmpSentAt);
          } else {
            _result = null;
          }
          return _result;
        } finally {
          _cursor.close();
          _statement.release();
        }
      }
    }, $completion);
  }

  @Override
  public Object countSentSince(final Date since, final Continuation<? super Integer> $completion) {
    final String _sql = "SELECT COUNT(*) FROM send_jobs WHERE localStatus IN ('submitted', 'confirmed') AND sentAt >= ?";
    final RoomSQLiteQuery _statement = RoomSQLiteQuery.acquire(_sql, 1);
    int _argIndex = 1;
    final Long _tmp = __dateConverters.toLong(since);
    if (_tmp == null) {
      _statement.bindNull(_argIndex);
    } else {
      _statement.bindLong(_argIndex, _tmp);
    }
    final CancellationSignal _cancellationSignal = DBUtil.createCancellationSignal();
    return CoroutinesRoom.execute(__db, false, _cancellationSignal, new Callable<Integer>() {
      @Override
      @NonNull
      public Integer call() throws Exception {
        final Cursor _cursor = DBUtil.query(__db, _statement, false, null);
        try {
          final Integer _result;
          if (_cursor.moveToFirst()) {
            final int _tmp_1;
            _tmp_1 = _cursor.getInt(0);
            _result = _tmp_1;
          } else {
            _result = 0;
          }
          return _result;
        } finally {
          _cursor.close();
          _statement.release();
        }
      }
    }, $completion);
  }

  @Override
  public Object countFailedSince(final Date since,
      final Continuation<? super Integer> $completion) {
    final String _sql = "SELECT COUNT(*) FROM send_jobs WHERE localStatus = 'failed' AND createdAt >= ?";
    final RoomSQLiteQuery _statement = RoomSQLiteQuery.acquire(_sql, 1);
    int _argIndex = 1;
    final Long _tmp = __dateConverters.toLong(since);
    if (_tmp == null) {
      _statement.bindNull(_argIndex);
    } else {
      _statement.bindLong(_argIndex, _tmp);
    }
    final CancellationSignal _cancellationSignal = DBUtil.createCancellationSignal();
    return CoroutinesRoom.execute(__db, false, _cancellationSignal, new Callable<Integer>() {
      @Override
      @NonNull
      public Integer call() throws Exception {
        final Cursor _cursor = DBUtil.query(__db, _statement, false, null);
        try {
          final Integer _result;
          if (_cursor.moveToFirst()) {
            final int _tmp_1;
            _tmp_1 = _cursor.getInt(0);
            _result = _tmp_1;
          } else {
            _result = 0;
          }
          return _result;
        } finally {
          _cursor.close();
          _statement.release();
        }
      }
    }, $completion);
  }

  @Override
  public Object countTotalSince(final Date since, final Continuation<? super Integer> $completion) {
    final String _sql = "SELECT COUNT(*) FROM send_jobs WHERE createdAt >= ?";
    final RoomSQLiteQuery _statement = RoomSQLiteQuery.acquire(_sql, 1);
    int _argIndex = 1;
    final Long _tmp = __dateConverters.toLong(since);
    if (_tmp == null) {
      _statement.bindNull(_argIndex);
    } else {
      _statement.bindLong(_argIndex, _tmp);
    }
    final CancellationSignal _cancellationSignal = DBUtil.createCancellationSignal();
    return CoroutinesRoom.execute(__db, false, _cancellationSignal, new Callable<Integer>() {
      @Override
      @NonNull
      public Integer call() throws Exception {
        final Cursor _cursor = DBUtil.query(__db, _statement, false, null);
        try {
          final Integer _result;
          if (_cursor.moveToFirst()) {
            final int _tmp_1;
            _tmp_1 = _cursor.getInt(0);
            _result = _tmp_1;
          } else {
            _result = 0;
          }
          return _result;
        } finally {
          _cursor.close();
          _statement.release();
        }
      }
    }, $completion);
  }

  @Override
  public Object countRecentSent(final String recipient, final String message, final Date since,
      final Continuation<? super Integer> $completion) {
    final String _sql = "\n"
            + "        SELECT COUNT(*) FROM send_jobs\n"
            + "        WHERE recipient = ?\n"
            + "          AND message   = ?\n"
            + "          AND localStatus IN ('sending', 'submitted', 'confirmed', 'sent')\n"
            + "          AND createdAt >= ?\n"
            + "    ";
    final RoomSQLiteQuery _statement = RoomSQLiteQuery.acquire(_sql, 3);
    int _argIndex = 1;
    _statement.bindString(_argIndex, recipient);
    _argIndex = 2;
    _statement.bindString(_argIndex, message);
    _argIndex = 3;
    final Long _tmp = __dateConverters.toLong(since);
    if (_tmp == null) {
      _statement.bindNull(_argIndex);
    } else {
      _statement.bindLong(_argIndex, _tmp);
    }
    final CancellationSignal _cancellationSignal = DBUtil.createCancellationSignal();
    return CoroutinesRoom.execute(__db, false, _cancellationSignal, new Callable<Integer>() {
      @Override
      @NonNull
      public Integer call() throws Exception {
        final Cursor _cursor = DBUtil.query(__db, _statement, false, null);
        try {
          final Integer _result;
          if (_cursor.moveToFirst()) {
            final int _tmp_1;
            _tmp_1 = _cursor.getInt(0);
            _result = _tmp_1;
          } else {
            _result = 0;
          }
          return _result;
        } finally {
          _cursor.close();
          _statement.release();
        }
      }
    }, $completion);
  }

  @Override
  public Object getSuccessfullySentSince(final Date since,
      final Continuation<? super List<SendJobEntity>> $completion) {
    final String _sql = "\n"
            + "        SELECT * FROM send_jobs\n"
            + "        WHERE localStatus IN ('submitted', 'confirmed', 'sent')\n"
            + "          AND createdAt >= ?\n"
            + "    ";
    final RoomSQLiteQuery _statement = RoomSQLiteQuery.acquire(_sql, 1);
    int _argIndex = 1;
    final Long _tmp = __dateConverters.toLong(since);
    if (_tmp == null) {
      _statement.bindNull(_argIndex);
    } else {
      _statement.bindLong(_argIndex, _tmp);
    }
    final CancellationSignal _cancellationSignal = DBUtil.createCancellationSignal();
    return CoroutinesRoom.execute(__db, false, _cancellationSignal, new Callable<List<SendJobEntity>>() {
      @Override
      @NonNull
      public List<SendJobEntity> call() throws Exception {
        final Cursor _cursor = DBUtil.query(__db, _statement, false, null);
        try {
          final int _cursorIndexOfJobId = CursorUtil.getColumnIndexOrThrow(_cursor, "jobId");
          final int _cursorIndexOfRecipient = CursorUtil.getColumnIndexOrThrow(_cursor, "recipient");
          final int _cursorIndexOfMessage = CursorUtil.getColumnIndexOrThrow(_cursor, "message");
          final int _cursorIndexOfPriority = CursorUtil.getColumnIndexOrThrow(_cursor, "priority");
          final int _cursorIndexOfSource = CursorUtil.getColumnIndexOrThrow(_cursor, "source");
          final int _cursorIndexOfLocalStatus = CursorUtil.getColumnIndexOrThrow(_cursor, "localStatus");
          final int _cursorIndexOfSendType = CursorUtil.getColumnIndexOrThrow(_cursor, "sendType");
          final int _cursorIndexOfErrorMessage = CursorUtil.getColumnIndexOrThrow(_cursor, "errorMessage");
          final int _cursorIndexOfCreatedAt = CursorUtil.getColumnIndexOrThrow(_cursor, "createdAt");
          final int _cursorIndexOfSentAt = CursorUtil.getColumnIndexOrThrow(_cursor, "sentAt");
          final List<SendJobEntity> _result = new ArrayList<SendJobEntity>(_cursor.getCount());
          while (_cursor.moveToNext()) {
            final SendJobEntity _item;
            final String _tmpJobId;
            _tmpJobId = _cursor.getString(_cursorIndexOfJobId);
            final String _tmpRecipient;
            _tmpRecipient = _cursor.getString(_cursorIndexOfRecipient);
            final String _tmpMessage;
            _tmpMessage = _cursor.getString(_cursorIndexOfMessage);
            final String _tmpPriority;
            _tmpPriority = _cursor.getString(_cursorIndexOfPriority);
            final String _tmpSource;
            if (_cursor.isNull(_cursorIndexOfSource)) {
              _tmpSource = null;
            } else {
              _tmpSource = _cursor.getString(_cursorIndexOfSource);
            }
            final String _tmpLocalStatus;
            _tmpLocalStatus = _cursor.getString(_cursorIndexOfLocalStatus);
            final String _tmpSendType;
            if (_cursor.isNull(_cursorIndexOfSendType)) {
              _tmpSendType = null;
            } else {
              _tmpSendType = _cursor.getString(_cursorIndexOfSendType);
            }
            final String _tmpErrorMessage;
            if (_cursor.isNull(_cursorIndexOfErrorMessage)) {
              _tmpErrorMessage = null;
            } else {
              _tmpErrorMessage = _cursor.getString(_cursorIndexOfErrorMessage);
            }
            final Date _tmpCreatedAt;
            final Long _tmp_1;
            if (_cursor.isNull(_cursorIndexOfCreatedAt)) {
              _tmp_1 = null;
            } else {
              _tmp_1 = _cursor.getLong(_cursorIndexOfCreatedAt);
            }
            final Date _tmp_2 = __dateConverters.fromLong(_tmp_1);
            if (_tmp_2 == null) {
              throw new IllegalStateException("Expected NON-NULL 'java.util.Date', but it was NULL.");
            } else {
              _tmpCreatedAt = _tmp_2;
            }
            final Date _tmpSentAt;
            final Long _tmp_3;
            if (_cursor.isNull(_cursorIndexOfSentAt)) {
              _tmp_3 = null;
            } else {
              _tmp_3 = _cursor.getLong(_cursorIndexOfSentAt);
            }
            _tmpSentAt = __dateConverters.fromLong(_tmp_3);
            _item = new SendJobEntity(_tmpJobId,_tmpRecipient,_tmpMessage,_tmpPriority,_tmpSource,_tmpLocalStatus,_tmpSendType,_tmpErrorMessage,_tmpCreatedAt,_tmpSentAt);
            _result.add(_item);
          }
          return _result;
        } finally {
          _cursor.close();
          _statement.release();
        }
      }
    }, $completion);
  }

  @Override
  public Object getQueuedJobs(final Continuation<? super List<SendJobEntity>> $completion) {
    final String _sql = "SELECT * FROM send_jobs WHERE localStatus = 'queued' ORDER BY createdAt ASC";
    final RoomSQLiteQuery _statement = RoomSQLiteQuery.acquire(_sql, 0);
    final CancellationSignal _cancellationSignal = DBUtil.createCancellationSignal();
    return CoroutinesRoom.execute(__db, false, _cancellationSignal, new Callable<List<SendJobEntity>>() {
      @Override
      @NonNull
      public List<SendJobEntity> call() throws Exception {
        final Cursor _cursor = DBUtil.query(__db, _statement, false, null);
        try {
          final int _cursorIndexOfJobId = CursorUtil.getColumnIndexOrThrow(_cursor, "jobId");
          final int _cursorIndexOfRecipient = CursorUtil.getColumnIndexOrThrow(_cursor, "recipient");
          final int _cursorIndexOfMessage = CursorUtil.getColumnIndexOrThrow(_cursor, "message");
          final int _cursorIndexOfPriority = CursorUtil.getColumnIndexOrThrow(_cursor, "priority");
          final int _cursorIndexOfSource = CursorUtil.getColumnIndexOrThrow(_cursor, "source");
          final int _cursorIndexOfLocalStatus = CursorUtil.getColumnIndexOrThrow(_cursor, "localStatus");
          final int _cursorIndexOfSendType = CursorUtil.getColumnIndexOrThrow(_cursor, "sendType");
          final int _cursorIndexOfErrorMessage = CursorUtil.getColumnIndexOrThrow(_cursor, "errorMessage");
          final int _cursorIndexOfCreatedAt = CursorUtil.getColumnIndexOrThrow(_cursor, "createdAt");
          final int _cursorIndexOfSentAt = CursorUtil.getColumnIndexOrThrow(_cursor, "sentAt");
          final List<SendJobEntity> _result = new ArrayList<SendJobEntity>(_cursor.getCount());
          while (_cursor.moveToNext()) {
            final SendJobEntity _item;
            final String _tmpJobId;
            _tmpJobId = _cursor.getString(_cursorIndexOfJobId);
            final String _tmpRecipient;
            _tmpRecipient = _cursor.getString(_cursorIndexOfRecipient);
            final String _tmpMessage;
            _tmpMessage = _cursor.getString(_cursorIndexOfMessage);
            final String _tmpPriority;
            _tmpPriority = _cursor.getString(_cursorIndexOfPriority);
            final String _tmpSource;
            if (_cursor.isNull(_cursorIndexOfSource)) {
              _tmpSource = null;
            } else {
              _tmpSource = _cursor.getString(_cursorIndexOfSource);
            }
            final String _tmpLocalStatus;
            _tmpLocalStatus = _cursor.getString(_cursorIndexOfLocalStatus);
            final String _tmpSendType;
            if (_cursor.isNull(_cursorIndexOfSendType)) {
              _tmpSendType = null;
            } else {
              _tmpSendType = _cursor.getString(_cursorIndexOfSendType);
            }
            final String _tmpErrorMessage;
            if (_cursor.isNull(_cursorIndexOfErrorMessage)) {
              _tmpErrorMessage = null;
            } else {
              _tmpErrorMessage = _cursor.getString(_cursorIndexOfErrorMessage);
            }
            final Date _tmpCreatedAt;
            final Long _tmp;
            if (_cursor.isNull(_cursorIndexOfCreatedAt)) {
              _tmp = null;
            } else {
              _tmp = _cursor.getLong(_cursorIndexOfCreatedAt);
            }
            final Date _tmp_1 = __dateConverters.fromLong(_tmp);
            if (_tmp_1 == null) {
              throw new IllegalStateException("Expected NON-NULL 'java.util.Date', but it was NULL.");
            } else {
              _tmpCreatedAt = _tmp_1;
            }
            final Date _tmpSentAt;
            final Long _tmp_2;
            if (_cursor.isNull(_cursorIndexOfSentAt)) {
              _tmp_2 = null;
            } else {
              _tmp_2 = _cursor.getLong(_cursorIndexOfSentAt);
            }
            _tmpSentAt = __dateConverters.fromLong(_tmp_2);
            _item = new SendJobEntity(_tmpJobId,_tmpRecipient,_tmpMessage,_tmpPriority,_tmpSource,_tmpLocalStatus,_tmpSendType,_tmpErrorMessage,_tmpCreatedAt,_tmpSentAt);
            _result.add(_item);
          }
          return _result;
        } finally {
          _cursor.close();
          _statement.release();
        }
      }
    }, $completion);
  }

  @Override
  public Object getFailedJobs(final Continuation<? super List<SendJobEntity>> $completion) {
    final String _sql = "SELECT * FROM send_jobs WHERE localStatus = 'failed' ORDER BY createdAt ASC";
    final RoomSQLiteQuery _statement = RoomSQLiteQuery.acquire(_sql, 0);
    final CancellationSignal _cancellationSignal = DBUtil.createCancellationSignal();
    return CoroutinesRoom.execute(__db, false, _cancellationSignal, new Callable<List<SendJobEntity>>() {
      @Override
      @NonNull
      public List<SendJobEntity> call() throws Exception {
        final Cursor _cursor = DBUtil.query(__db, _statement, false, null);
        try {
          final int _cursorIndexOfJobId = CursorUtil.getColumnIndexOrThrow(_cursor, "jobId");
          final int _cursorIndexOfRecipient = CursorUtil.getColumnIndexOrThrow(_cursor, "recipient");
          final int _cursorIndexOfMessage = CursorUtil.getColumnIndexOrThrow(_cursor, "message");
          final int _cursorIndexOfPriority = CursorUtil.getColumnIndexOrThrow(_cursor, "priority");
          final int _cursorIndexOfSource = CursorUtil.getColumnIndexOrThrow(_cursor, "source");
          final int _cursorIndexOfLocalStatus = CursorUtil.getColumnIndexOrThrow(_cursor, "localStatus");
          final int _cursorIndexOfSendType = CursorUtil.getColumnIndexOrThrow(_cursor, "sendType");
          final int _cursorIndexOfErrorMessage = CursorUtil.getColumnIndexOrThrow(_cursor, "errorMessage");
          final int _cursorIndexOfCreatedAt = CursorUtil.getColumnIndexOrThrow(_cursor, "createdAt");
          final int _cursorIndexOfSentAt = CursorUtil.getColumnIndexOrThrow(_cursor, "sentAt");
          final List<SendJobEntity> _result = new ArrayList<SendJobEntity>(_cursor.getCount());
          while (_cursor.moveToNext()) {
            final SendJobEntity _item;
            final String _tmpJobId;
            _tmpJobId = _cursor.getString(_cursorIndexOfJobId);
            final String _tmpRecipient;
            _tmpRecipient = _cursor.getString(_cursorIndexOfRecipient);
            final String _tmpMessage;
            _tmpMessage = _cursor.getString(_cursorIndexOfMessage);
            final String _tmpPriority;
            _tmpPriority = _cursor.getString(_cursorIndexOfPriority);
            final String _tmpSource;
            if (_cursor.isNull(_cursorIndexOfSource)) {
              _tmpSource = null;
            } else {
              _tmpSource = _cursor.getString(_cursorIndexOfSource);
            }
            final String _tmpLocalStatus;
            _tmpLocalStatus = _cursor.getString(_cursorIndexOfLocalStatus);
            final String _tmpSendType;
            if (_cursor.isNull(_cursorIndexOfSendType)) {
              _tmpSendType = null;
            } else {
              _tmpSendType = _cursor.getString(_cursorIndexOfSendType);
            }
            final String _tmpErrorMessage;
            if (_cursor.isNull(_cursorIndexOfErrorMessage)) {
              _tmpErrorMessage = null;
            } else {
              _tmpErrorMessage = _cursor.getString(_cursorIndexOfErrorMessage);
            }
            final Date _tmpCreatedAt;
            final Long _tmp;
            if (_cursor.isNull(_cursorIndexOfCreatedAt)) {
              _tmp = null;
            } else {
              _tmp = _cursor.getLong(_cursorIndexOfCreatedAt);
            }
            final Date _tmp_1 = __dateConverters.fromLong(_tmp);
            if (_tmp_1 == null) {
              throw new IllegalStateException("Expected NON-NULL 'java.util.Date', but it was NULL.");
            } else {
              _tmpCreatedAt = _tmp_1;
            }
            final Date _tmpSentAt;
            final Long _tmp_2;
            if (_cursor.isNull(_cursorIndexOfSentAt)) {
              _tmp_2 = null;
            } else {
              _tmp_2 = _cursor.getLong(_cursorIndexOfSentAt);
            }
            _tmpSentAt = __dateConverters.fromLong(_tmp_2);
            _item = new SendJobEntity(_tmpJobId,_tmpRecipient,_tmpMessage,_tmpPriority,_tmpSource,_tmpLocalStatus,_tmpSendType,_tmpErrorMessage,_tmpCreatedAt,_tmpSentAt);
            _result.add(_item);
          }
          return _result;
        } finally {
          _cursor.close();
          _statement.release();
        }
      }
    }, $completion);
  }

  @NonNull
  public static List<Class<?>> getRequiredConverters() {
    return Collections.emptyList();
  }
}

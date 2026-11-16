// Batch 6B —— P5 探针：SQLite（rusqlite bundled）持久化与并发语义。
//
// 生产侧关注点：WAL 模式、事务、断电级持久化（这里用 close/reopen 模拟进程重启）、
// 千行级写入耗时（本地曲库索引量级）。

use std::time::Instant;

use rusqlite::{Connection, OpenFlags};

const ROWS: i64 = 1000;

fn check(results: &mut Vec<serde_json::Value>, name: &str, ok: bool, detail: serde_json::Value) {
    results.push(serde_json::json!({ "name": name, "ok": ok, "detail": detail }));
}

pub fn run_suite(db_dir: &std::path::Path) -> Result<serde_json::Value, String> {
    std::fs::create_dir_all(db_dir).map_err(|e| e.to_string())?;
    let db_path = db_dir.join("b6b-probe.sqlite3");
    // 删除旧库，保证每次探针从零开始。
    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(db_dir.join("b6b-probe.sqlite3-wal"));
    let _ = std::fs::remove_file(db_dir.join("b6b-probe.sqlite3-shm"));

    let mut results: Vec<serde_json::Value> = Vec::new();
    let started = Instant::now();

    let mut conn = Connection::open_with_flags(
        &db_path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
    )
    .map_err(|e| e.to_string())?;

    // WAL 模式
    let journal: String = conn
        .query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    check(&mut results, "wal_mode", journal.eq_ignore_ascii_case("wal"), serde_json::json!(journal));

    conn.execute_batch(
        "CREATE TABLE probe(id INTEGER PRIMARY KEY, val TEXT NOT NULL, ts INTEGER NOT NULL);
         CREATE INDEX idx_probe_ts ON probe(ts);",
    )
    .map_err(|e| e.to_string())?;
    check(&mut results, "create_table", true, serde_json::json!(null));

    // 批量插入（事务内 1000 行）
    let t_insert = Instant::now();
    {
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        for i in 0..ROWS {
            tx.execute("INSERT INTO probe(val, ts) VALUES(?1, ?2)", rusqlite::params![format!("row-{i}"), i as i64])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
    }
    let insert_ms = t_insert.elapsed().as_millis() as u64;

    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM probe", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    check(&mut results, "insert_1000", count == ROWS, serde_json::json!({ "count": count, "elapsedMs": insert_ms }));

    // 索引查询
    let hit: Option<String> = conn
        .query_row("SELECT val FROM probe WHERE ts = ?1", rusqlite::params![777], |r| r.get(0))
        .ok();
    check(&mut results, "indexed_lookup", hit.as_deref() == Some("row-777"), serde_json::json!(hit));

    // 回滚语义：事务内删除全部后回滚，行数不变
    {
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM probe", []).map_err(|e| e.to_string())?;
        tx.rollback().map_err(|e| e.to_string())?;
    }
    let count_after_rollback: i64 = conn
        .query_row("SELECT COUNT(*) FROM probe", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    check(&mut results, "rollback_preserves_rows", count_after_rollback == ROWS, serde_json::json!(count_after_rollback));

    let close_elapsed = started.elapsed().as_millis() as u64;
    drop(conn);

    // 重新打开：模拟进程重启后的持久化
    let conn2 = Connection::open(&db_path).map_err(|e| e.to_string())?;
    let count_reopen: i64 = conn2
        .query_row("SELECT COUNT(*) FROM probe", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let wal_file_exists = db_dir.join("b6b-probe.sqlite3-wal").exists() || {
        // 正常关闭后 WAL 可能已被 checkpoint 合并进主库——两者都算持久化成立。
        std::fs::metadata(&db_path).map(|m| m.len() > 0).unwrap_or(false)
    };
    check(
        &mut results,
        "persist_after_reopen",
        count_reopen == ROWS && wal_file_exists,
        serde_json::json!({ "countReopen": count_reopen }),
    );
    let db_bytes = std::fs::metadata(&db_path).map(|m| m.len()).unwrap_or(0);

    Ok(serde_json::json!({
        "dbPath": db_path.to_string_lossy(),
        "dbBytes": db_bytes,
        "rows": ROWS,
        "insertMs": insert_ms,
        "totalMs": close_elapsed,
        "checks": results,
        "allOk": results.iter().all(|r| r["ok"] == true),
    }))
}

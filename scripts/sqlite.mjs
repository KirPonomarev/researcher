import { DatabaseSync } from 'node:sqlite';

export function database(file) {
  const native = new DatabaseSync(file);
  native.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  return {
    exec(input) {
      if (typeof input === 'string') native.exec(input);
      else native.prepare(input.sql).run(...input.bind);
    },
    selectObject(sql, bind = []) {
      const row = native.prepare(sql).get(...bind);
      return row && { ...row };
    },
    selectObjects(sql, bind = []) {
      return native.prepare(sql).all(...bind).map(row => ({ ...row }));
    },
    selectValue(sql, bind = []) {
      const row = native.prepare(sql).get(...bind);
      return row && Object.values(row)[0];
    },
    transaction(fn) {
      native.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        native.exec('COMMIT');
        return result;
      } catch (error) {
        native.exec('ROLLBACK');
        throw error;
      }
    },
    close: () => native.close()
  };
}

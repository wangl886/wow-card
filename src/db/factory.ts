import { createDbConnection } from './connection';
import type { D1Database } from '../types';
import { KeycardDB } from './operations';

// 数据库工厂类，用于创建数据库操作实例
export class DatabaseFactory {
	private db: ReturnType<typeof createDbConnection>;
	private keycardDB?: KeycardDB;

	constructor(d1Database: D1Database) {
		this.db = createDbConnection(d1Database);
	}

	// 获取 KeycardDB 实例（单例模式）
	getKeycardDB(): KeycardDB {
		if (!this.keycardDB) {
			this.keycardDB = new KeycardDB(this.db);
		}
		return this.keycardDB;
	}

	// 获取原始数据库连接（用于高级操作）
	getConnection() {
		return this.db;
	}
}

// 便捷函数：创建数据库工厂实例
export function createDatabaseFactory(d1Database: D1Database): DatabaseFactory {
	return new DatabaseFactory(d1Database);
}

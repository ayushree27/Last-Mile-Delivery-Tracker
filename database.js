const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcryptjs');
const path = require('path');
require('dotenv').config();

const dbFile = path.resolve(__dirname, process.env.DB_FILE || 'delivery_tracker.db');
const db = new sqlite3.Database(dbFile);

// Helper to run query with Promise
const dbRun = (sql, params = []) => {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve({ id: this.lastID, changes: this.changes });
    });
  });
};

const dbGet = (sql, params = []) => {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
};

const dbAll = (sql, params = []) => {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
};

const dbExec = (sql) => {
  return new Promise((resolve, reject) => {
    db.exec(sql, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
};

// Database Initialization
async function initDatabase() {
  // Create tables
  await dbExec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT CHECK(role IN ('admin', 'customer', 'agent')) NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS zones (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      description TEXT
    );

    CREATE TABLE IF NOT EXISTS areas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      zip_code TEXT UNIQUE NOT NULL,
      area_name TEXT NOT NULL,
      zone_id INTEGER NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      FOREIGN KEY (zone_id) REFERENCES zones(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS rate_cards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_type TEXT CHECK(order_type IN ('B2B', 'B2C')) NOT NULL,
      is_inter_zone INTEGER CHECK(is_inter_zone IN (0, 1)) NOT NULL,
      base_weight REAL NOT NULL,
      base_rate REAL NOT NULL,
      per_kg_excess_rate REAL NOT NULL,
      cod_surcharge REAL NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(order_type, is_inter_zone)
    );

    CREATE TABLE IF NOT EXISTS agents (
      user_id INTEGER PRIMARY KEY,
      status TEXT CHECK(status IN ('available', 'busy', 'offline')) NOT NULL DEFAULT 'offline',
      current_latitude REAL NOT NULL,
      current_longitude REAL NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tracking_number TEXT UNIQUE NOT NULL,
      customer_id INTEGER NOT NULL,
      pickup_address TEXT NOT NULL,
      pickup_zip TEXT NOT NULL,
      drop_address TEXT NOT NULL,
      drop_zip TEXT NOT NULL,
      length REAL NOT NULL,
      width REAL NOT NULL,
      height REAL NOT NULL,
      actual_weight REAL NOT NULL,
      volumetric_weight REAL NOT NULL,
      chargeable_weight REAL NOT NULL,
      order_type TEXT CHECK(order_type IN ('B2B', 'B2C')) NOT NULL,
      payment_type TEXT CHECK(payment_type IN ('Prepaid', 'COD')) NOT NULL,
      base_charge REAL NOT NULL,
      weight_charge REAL NOT NULL,
      cod_charge REAL NOT NULL,
      total_charge REAL NOT NULL,
      status TEXT CHECK(status IN ('Pending Assignment', 'Picked Up', 'In Transit', 'Out for Delivery', 'Delivered', 'Failed', 'Rescheduled')) NOT NULL DEFAULT 'Pending Assignment',
      assigned_agent_id INTEGER,
      scheduled_delivery_date TEXT NOT NULL,
      failure_reason TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (customer_id) REFERENCES users(id),
      FOREIGN KEY (assigned_agent_id) REFERENCES users(id),
      FOREIGN KEY (pickup_zip) REFERENCES areas(zip_code),
      FOREIGN KEY (drop_zip) REFERENCES areas(zip_code)
    );

    CREATE TABLE IF NOT EXISTS order_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      status TEXT NOT NULL,
      actor_id INTEGER NOT NULL,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
      FOREIGN KEY (actor_id) REFERENCES users(id)
    );
  `);

  // Seed default data if users table is empty
  const userCount = await dbGet("SELECT COUNT(*) as count FROM users");
  if (userCount.count === 0) {
    console.log("Seeding initial database tables...");
    
    // Passwords hash
    const adminHash = bcrypt.hashSync("admin123", 10);
    const customerHash = bcrypt.hashSync("customer123", 10);
    const agent1Hash = bcrypt.hashSync("agent123", 10);
    const agent2Hash = bcrypt.hashSync("agent223", 10);

    // Users
    const adminId = (await dbRun("INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)", ["System Admin", "admin@tracker.com", adminHash, "admin"])).id;
    const customerId = (await dbRun("INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)", ["Acme Corporation", "customer@tracker.com", customerHash, "customer"])).id;
    const agent1Id = (await dbRun("INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)", ["Dave Miller (Agent 1)", "agent1@tracker.com", agent1Hash, "agent"])).id;
    const agent2Id = (await dbRun("INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)", ["Sarah Connor (Agent 2)", "agent2@tracker.com", agent2Hash, "agent"])).id;

    // Zones
    const zoneA = (await dbRun("INSERT INTO zones (name, description) VALUES (?, ?)", ["Zone A", "Central & West Delhi"])).id;
    const zoneB = (await dbRun("INSERT INTO zones (name, description) VALUES (?, ?)", ["Zone B", "South & East Delhi"])).id;
    const zoneC = (await dbRun("INSERT INTO zones (name, description) VALUES (?, ?)", ["Zone C", "Southwest & Central-South Delhi"])).id;

    // Areas
    await dbRun("INSERT INTO areas (zip_code, area_name, zone_id, latitude, longitude) VALUES (?, ?, ?, ?, ?)", ["110001", "Connaught Place", zoneA, 28.6304, 77.2177]);
    await dbRun("INSERT INTO areas (zip_code, area_name, zone_id, latitude, longitude) VALUES (?, ?, ?, ?, ?)", ["110019", "Kalkaji", zoneB, 28.5398, 77.2602]);
    await dbRun("INSERT INTO areas (zip_code, area_name, zone_id, latitude, longitude) VALUES (?, ?, ?, ?, ?)", ["110003", "Lodhi Road", zoneC, 28.5919, 77.2282]);
    await dbRun("INSERT INTO areas (zip_code, area_name, zone_id, latitude, longitude) VALUES (?, ?, ?, ?, ?)", ["110091", "Mayur Vihar", zoneB, 28.6015, 77.2974]);
    await dbRun("INSERT INTO areas (zip_code, area_name, zone_id, latitude, longitude) VALUES (?, ?, ?, ?, ?)", ["110005", "Karol Bagh", zoneC, 28.6433, 77.1912]);

    // Rate cards: order_type, is_inter_zone, base_weight, base_rate, per_kg_excess_rate, cod_surcharge
    await dbRun("INSERT INTO rate_cards (order_type, is_inter_zone, base_weight, base_rate, per_kg_excess_rate, cod_surcharge) VALUES (?, ?, ?, ?, ?, ?)", ["B2B", 0, 5.0, 15.0, 2.50, 5.00]); // Intra B2B
    await dbRun("INSERT INTO rate_cards (order_type, is_inter_zone, base_weight, base_rate, per_kg_excess_rate, cod_surcharge) VALUES (?, ?, ?, ?, ?, ?)", ["B2B", 1, 5.0, 25.0, 4.00, 7.50]); // Inter B2B
    await dbRun("INSERT INTO rate_cards (order_type, is_inter_zone, base_weight, base_rate, per_kg_excess_rate, cod_surcharge) VALUES (?, ?, ?, ?, ?, ?)", ["B2C", 0, 2.0, 8.0, 1.50, 2.00]);  // Intra B2C
    await dbRun("INSERT INTO rate_cards (order_type, is_inter_zone, base_weight, base_rate, per_kg_excess_rate, cod_surcharge) VALUES (?, ?, ?, ?, ?, ?)", ["B2C", 1, 2.0, 14.0, 2.50, 3.50]); // Inter B2C

    // Agents
    await dbRun("INSERT INTO agents (user_id, status, current_latitude, current_longitude) VALUES (?, ?, ?, ?)", [agent1Id, "available", 28.6300, 77.2170]); // near zone A (Connaught Place)
    await dbRun("INSERT INTO agents (user_id, status, current_latitude, current_longitude) VALUES (?, ?, ?, ?)", [agent2Id, "available", 28.6010, 77.2970]); // near zone B (Mayur Vihar)
    
    console.log("Database seeded successfully!");
  }
}

module.exports = {
  db,
  dbRun,
  dbGet,
  dbAll,
  dbExec,
  initDatabase
};

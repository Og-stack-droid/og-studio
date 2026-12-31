'use strict';
// Older databases only allowed cash and transfer. The upgrade must keep every row and run only once.
process.env.NODE_ENV = 'test';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

describe('Upgrading an existing database', () => {
  it('widens the payment-method check without losing rows, and only once', () => {
    const { allowBankPayments } = require('../lib/db');
    const d = new DatabaseSync(':memory:');
    d.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY);
      CREATE TABLE orders (
        id INTEGER PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        user_id INTEGER REFERENCES users(id),
        payment_method TEXT NOT NULL CHECK(payment_method IN ('cod','transfer'))
      );
      CREATE INDEX idx_orders_user ON orders(user_id);
      CREATE TABLE order_items (id INTEGER PRIMARY KEY, order_id INTEGER REFERENCES orders(id));
      INSERT INTO users VALUES (1);
      INSERT INTO orders VALUES (1,'OG-AAAAAAAA',1,'cod'),(2,'OG-BBBBBBBB',1,'transfer');
      INSERT INTO order_items VALUES (1,2);
    `);
    assert.throws(() => d.exec("INSERT INTO orders VALUES (3,'OG-CCCCCCCC',1,'bank')"));
    assert.equal(allowBankPayments(d), true);
    d.exec("INSERT INTO orders VALUES (3,'OG-CCCCCCCC',1,'bank')");
    assert.equal(d.prepare('SELECT COUNT(*) n FROM orders').get().n, 3);
    assert.equal(d.prepare('SELECT order_id FROM order_items').get().order_id, 2);
    assert.ok(
      d.prepare("SELECT 1 x FROM sqlite_master WHERE name='idx_orders_user'").get(),
      'index kept'
    );
    assert.throws(() => d.exec("INSERT INTO orders VALUES (4,'OG-DDDDDDDD',1,'bitcoin')"));
    assert.equal(allowBankPayments(d), false);
  });
});

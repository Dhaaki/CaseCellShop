import { pool } from './client';

interface ProductSeed {
  sku: string;
  title: string;
  price: number;
  stock: number;
}

const SEED_PRODUCTS: ProductSeed[] = [
  { sku: 'CASE-001', title: 'iPhone 15 Case - Clear', price: 29.90, stock: 100 },
  { sku: 'CASE-002', title: 'Samsung S24 Case - Leather', price: 49.90, stock: 50 },
  { sku: 'CASE-003', title: 'Motorola G84 Case - Silicone', price: 19.90, stock: 200 },
  { sku: 'CASE-004', title: 'iPhone 14 Case - MagSafe', price: 79.90, stock: 30 },
  { sku: 'CASE-005', title: 'Universal Wallet Case', price: 39.90, stock: 75 },
];

export async function seedDatabase(): Promise<void> {
  const client = await pool.connect();
  try {
    const result = await client.query<{ count: string }>('SELECT COUNT(*) AS count FROM products');
    const count = parseInt(result.rows[0].count, 10);

    if (count > 0) {
      return;
    }

    await client.query('BEGIN');

    try {
      for (const product of SEED_PRODUCTS) {
        await client.query(
          'INSERT INTO products (sku, title, price, stock) VALUES ($1, $2, $3, $4)',
          [product.sku, product.title, product.price, product.stock],
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  } catch (err) {
    console.error({ err, operation: 'seedDatabase' }, 'seed failed');
    throw err;
  } finally {
    client.release();
  }
}

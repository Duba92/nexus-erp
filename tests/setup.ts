import 'fake-indexeddb/auto';
import '@testing-library/jest-dom/vitest';
import { beforeEach } from 'vitest';
import { db } from '@/src/lib/db';

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});

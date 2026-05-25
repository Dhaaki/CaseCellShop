import redis from './client';

export async function get(key: string): Promise<string | null> {
  return redis.get(key);
}

export async function set(key: string, value: string, ttl?: number): Promise<void> {
  if (ttl !== undefined) {
    await redis.set(key, value, 'EX', ttl);
  } else {
    await redis.set(key, value);
  }
}

export async function del(key: string): Promise<void> {
  await redis.del(key);
}

export async function incrby(key: string, amount: number): Promise<number> {
  return redis.incrby(key, amount);
}

export async function decrby(key: string, amount: number): Promise<number> {
  return redis.decrby(key, amount);
}

export async function evalScript(
  script: string,
  keys: string[],
  args: string[],
): Promise<unknown> {
  return redis.eval(script, keys.length, ...keys, ...args);
}

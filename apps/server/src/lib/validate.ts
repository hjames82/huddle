import { z } from 'zod';
import { badRequest } from './errors';

export function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const i = r.error.issues[0];
    throw badRequest(`${i.path.join('.') || 'input'}: ${i.message}`, 'validation');
  }
  return r.data;
}
export { z };

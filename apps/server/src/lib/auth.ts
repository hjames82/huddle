import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import type { FastifyRequest } from 'fastify';
import { config } from '../config';
import { unauthorized } from './errors';

export function signToken(userId: string): string {
  return jwt.sign({ sub: userId }, config.jwtSecret, { expiresIn: '30d' });
}

export function verifyToken(token: string): string | null {
  try {
    const p = jwt.verify(token, config.jwtSecret) as { sub?: string };
    return p.sub ?? null;
  } catch {
    return null;
  }
}

export const hashPassword = (p: string) => bcrypt.hash(p, 10);
export const checkPassword = (p: string, h: string) => bcrypt.compare(p, h);

/** Reads a bearer token from the Authorization header (or ?token= for file downloads). */
export function requireUser(req: FastifyRequest): string {
  const h = req.headers.authorization;
  let token = h?.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) token = (req.query as Record<string, string> | undefined)?.token ?? null;
  const uid = token ? verifyToken(token) : null;
  if (!uid) throw unauthorized();
  return uid;
}

export class HttpError extends Error {
  constructor(public status: number, public code: string, message?: string) {
    super(message ?? code);
  }
}
export const badRequest = (m: string, code = 'bad_request') => new HttpError(400, code, m);
export const unauthorized = (m = 'Please sign in') => new HttpError(401, 'unauthorized', m);
export const forbidden = (m = 'You do not have permission to do that') => new HttpError(403, 'forbidden', m);
export const notFound = (m = 'Not found') => new HttpError(404, 'not_found', m);
export const conflict = (m: string) => new HttpError(409, 'conflict', m);

import jwt from 'jsonwebtoken';
export class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
export function requireThat(condition, status, code, message) {
  if (!condition) throw new ApiError(status, code, message);
}
function secret() {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is required');
  return process.env.JWT_SECRET;
}
export function token(actor) {
  return jwt.sign({ sub: actor.id, role: actor.role }, secret(), { algorithm: 'HS256', expiresIn: '24h', issuer: 'tomato-live' });
}
export function auth(...roles) {
  return (req, res, next) => {
    try {
      const value = req.headers.authorization;
      requireThat(value?.startsWith('Bearer '), 401, 'UNAUTHENTICATED', 'Bearer token required');
      try { req.actor = jwt.verify(value.slice(7), secret(), { algorithms: ['HS256'], issuer: 'tomato-live' }); }
      catch { throw new ApiError(401, 'INVALID_TOKEN', 'Invalid or expired token'); }
      requireThat(!roles.length || roles.includes(req.actor.role), 403, 'FORBIDDEN', 'Role not allowed');
      next();
    } catch (e) { next(e); }
  };
}
export function owns(actor, order) {
  return actor.role === 'admin' || (actor.role === 'customer' && actor.sub === order.customer_id) ||
    (actor.role === 'restaurant' && actor.sub === order.restaurant_id) ||
    (actor.role === 'rider' && actor.sub === order.rider_id);
}
export function assertOwner(actor, order) {
  requireThat(order && owns(actor, order), 404, 'NOT_FOUND', 'Order not found');
}

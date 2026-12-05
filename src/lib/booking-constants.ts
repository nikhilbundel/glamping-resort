/**
 * Shared by the server and the browser (no secrets here).
 * HOLD_MINUTES: how long a guest who opened the payment window keeps their dates ("PAYING" in the admin calendar).
 * The Razorpay window closes a little earlier (CHECKOUT_TIMEOUT_SECONDS) so nobody can pay after their dates were released.
 */
export const HOLD_MINUTES = 5;
export const CHECKOUT_TIMEOUT_SECONDS = HOLD_MINUTES * 60 - 20;
export const holdText = (m = HOLD_MINUTES) => `${m} minute${m === 1 ? '' : 's'}`;

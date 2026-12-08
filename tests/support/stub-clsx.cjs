'use strict';
/** `clsx` is installed at the root, but the bundle must not depend on hoisting. */
function clsx(...inputs) {
  const out = [];
  const walk = (value) => {
    if (!value) return;
    if (typeof value === 'string' || typeof value === 'number') out.push(String(value));
    else if (Array.isArray(value)) value.forEach(walk);
    else if (typeof value === 'object') for (const [key, on] of Object.entries(value)) if (on) out.push(key);
  };
  inputs.forEach(walk);
  return out.join(' ');
}
module.exports = { clsx, default: clsx };
module.exports.clsx = clsx;

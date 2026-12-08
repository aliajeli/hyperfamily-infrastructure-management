'use strict';
/**
 * A stand-in for `tailwind-merge`, used only when the port-map test bundles the view.
 *
 * `tailwind-merge` is installed under `theme/`, which the backend test run does not
 * install; the map uses it through `cn()` only to de-duplicate class names, and no
 * assertion depends on which of two conflicting utilities survives. Joining the strings
 * is therefore enough to render the markup, and it keeps the test hermetic.
 */
function twMerge(...inputs) {
  return inputs.flat(Infinity).filter(Boolean).join(' ');
}
module.exports = { twMerge };
module.exports.default = module.exports;
module.exports.twMerge = twMerge;

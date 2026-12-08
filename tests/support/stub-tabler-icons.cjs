'use strict';
/**
 * Stand-ins for the Tabler icons the port map draws.
 *
 * The real package lives under `theme/`; the backend test run does not install it. These
 * render one empty `<svg>` each, so the markup keeps every structural node and the
 * assertions still describe what the browser receives.
 */
const React = require('react');

const make = (name) =>
  function StubIcon(props) {
    return React.createElement('svg', { 'data-icon': name, ...props });
  };

module.exports = {
  IconChevronDown: make('chevron-down'),
  IconChevronRight: make('chevron-right'),
  IconStack2: make('stack-2'),
  IconSearch: make('search'),
  IconX: make('x'),
};

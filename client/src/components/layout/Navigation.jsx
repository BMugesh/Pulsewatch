import React from 'react';
import { NavLink } from 'react-router-dom';

const NAV_ITEMS = [
  { to: '/', label: 'Overview', end: true },
  { to: '/monitors', label: 'Monitors', end: false },
  { to: '/incidents', label: 'Incidents', end: false },
  { to: '/settings', label: 'Settings', end: false },
];

export function Navigation() {
  return (
    <nav className="pw-nav" aria-label="Primary navigation">
      <ul className="pw-nav-list">
        {NAV_ITEMS.map((item) => (
          <li key={item.to}>
            <NavLink
              to={item.to}
              end={item.end}
              className="pw-nav-link"
            >
              {item.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

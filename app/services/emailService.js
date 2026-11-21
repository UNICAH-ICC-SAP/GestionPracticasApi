'use strict';

function normalizeEmail(value) {
    if (typeof value !== 'string') return '';
    const email = value.trim();
    if (!email) return '';
    const separator = email.lastIndexOf('@');
    return separator === -1 ? `${email}@unicah.edu`
        : `${email.slice(0, separator + 1)}${email.slice(separator + 1).toLowerCase()}`;
}

function isValidEmail(value) {
    return typeof value === 'string' && value.length <= 50 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

module.exports = { normalizeEmail, isValidEmail };

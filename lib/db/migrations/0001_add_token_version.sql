-- Migration: add token_version column to users table
-- Allows immediate JWT invalidation on password reset by comparing the
-- token's embedded tokenVersion against this column in requireJwt / requireAdmin.
-- IF NOT EXISTS makes this safe to apply on already-migrated databases.
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 0;

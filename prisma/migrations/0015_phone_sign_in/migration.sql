-- Phase 3: sign in with a mobile number and a one-time code (Better Auth phone-number plugin).
-- The number is stored in E.164 form and is unique; it is set only after the code is verified.
ALTER TABLE users ADD COLUMN "phoneNumber" text, ADD COLUMN "phoneNumberVerified" boolean DEFAULT false;
ALTER TABLE users ADD CONSTRAINT users_phone_format CHECK ("phoneNumber" IS NULL OR "phoneNumber" ~ '^\+91[6-9][0-9]{9}$');
CREATE UNIQUE INDEX "users_phoneNumber_key" ON users ("phoneNumber");

-- Required privileges for the Cloudflare Worker service_role used by catalog sync/admin APIs.
-- Grants are limited to the two catalog tables implicated by PostgREST permission errors.
GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.provider_offers TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.shop_categories TO service_role;

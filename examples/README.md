# Sample data

Fictional customers for trying Tendril without connecting any tools. The data goes in
through the same paths real data uses: CSV import, the tracking API and the REST API.

1. **Import customers.** In Tendril, go to Companies → Import and choose
   `sample-customers.csv`. That's 22 companies with plans, ARR, renewal dates, NPS and
   tickets.
   - Owners are matched to the demo users (maya@, luis@, sara@tendril.dev) if you ran
     the demo seed. Otherwise owners stay unassigned.
   - `industry` and `region` are imported if custom fields with those keys exist
     (Settings → Custom fields).
2. **Create an API key** in Settings → API & tracking.
3. **Send 60 days of product usage and CSM activity:**

   ```bash
   docker compose run --rm -v "$PWD/examples:/examples" \
     -e TENDRIL_HOST=http://api:4000 -e TENDRIL_API_KEY=tdl_your_key \
     api node /examples/simulate-usage.mjs
   ```

   If you have Node 18+ installed, you can instead run
   `TENDRIL_HOST=http://localhost:3000 TENDRIL_API_KEY=tdl_... node examples/simulate-usage.mjs`.

4. **Rescore** with Settings → Health score → Save and rescore, or wait for the hourly run.

Re-running the script is safe: duplicate events are ignored.

## Through HubSpot instead

`hubspot-import.csv` has the same 22 companies with 3 contacts each, in HubSpot's import
format. Import it in HubSpot (Import → File from computer → One file → Contacts and
Companies), then connect HubSpot in Tendril. See the HubSpot section in the main README.

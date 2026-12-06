-- One-time cleanup: delete all test data created during perf/audit/e2e runs
-- (perfcust*, finalcust*, zipcust*, coltestcust*, perfstaff*, finalstaff*, colteststaff*)
-- Runs with elevated privileges because the service role has no DELETE on
-- payments / audit_logs. Harmless no-op on any fresh database.

DELETE FROM notifications WHERE recipient_id IN ('5a5b2d0f-c0c0-4f6c-8ad2-a15f59400054','6859ba98-7747-4a7c-bc79-2dd09098c52a') OR payment_id IN ('aadd8c21-a77b-4ff0-8a62-2fcaa8dfb705','eebd7733-7448-4a3b-812f-1997e4c863bc','68838f2c-0c53-42a3-bb97-778890d15dd9');
DELETE FROM audit_logs   WHERE id IN ('f83e3e36-ea46-4e84-8210-5ed87229c65d','484fc562-001e-45e1-bdae-cad8193428ce','3b54825c-b712-472b-9a5e-6bede69b29df','a0985b33-9def-4740-8f2f-94fca2dcbe53','d0789d2c-098d-49ed-bdeb-0ce4f24c36da','c962fc80-2c26-41ae-bc68-878c1eec37cd','564ba55a-76d0-4659-b799-4d1b48beded2','b435f17a-7805-4fa9-b13c-802e3ec8b5ce','1100463e-f3d5-47aa-8d22-6d2d1a03c1e2');
DELETE FROM payments      WHERE id IN ('aadd8c21-a77b-4ff0-8a62-2fcaa8dfb705','eebd7733-7448-4a3b-812f-1997e4c863bc','68838f2c-0c53-42a3-bb97-778890d15dd9');
DELETE FROM customer_accounts WHERE id IN ('623b02fa-1982-4546-ae4f-f3b68d6a9216');
DELETE FROM staff         WHERE id IN ('05618acb-3ff1-4e3d-845b-0d8932961451');
DELETE FROM customers     WHERE id IN ('c1676683-cbee-4e6d-a619-271868c1b880');
DELETE FROM profiles      WHERE id IN ('5a5b2d0f-c0c0-4f6c-8ad2-a15f59400054','6859ba98-7747-4a7c-bc79-2dd09098c52a');

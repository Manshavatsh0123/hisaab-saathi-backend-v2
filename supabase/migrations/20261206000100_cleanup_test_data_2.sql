-- One-time cleanup: delete all test data created during perf/audit/e2e runs
-- (perfcust*, finalcust*, zipcust*, coltestcust*, perfstaff*, finalstaff*, colteststaff*)
-- Runs with elevated privileges because the service role has no DELETE on
-- payments / audit_logs. Harmless no-op on any fresh database.

DELETE FROM notifications WHERE recipient_id IN ('e3c19752-6f8c-41bd-b3bc-f4b3e1f30e60','d3d3f421-5703-4ac3-90c0-b72bf95969c7','98a55dcd-1f24-4395-abf2-4478a9efa27f','291cce9f-767d-4939-a543-19b79fb02c1d') OR payment_id IN ('4fa0faeb-b042-4804-b12b-79dc283d747b','388e6886-9e4a-484d-9676-1a164ce5dde3','5dd1deeb-9d23-472c-a156-0e52837857e3','c4af8d42-5801-4be6-a108-fb0d592ea865','0df84c1c-65c0-4e3b-908d-7bbb77c40cfa');
DELETE FROM audit_logs   WHERE id IN ('2bd2c2b1-6dd1-4e7f-aa55-c505e6008ba3','f3d4ba89-61e6-41eb-91b3-0b72003b60d3','37c25587-15d3-472c-a6b6-d613e88fcf0c','7e3d0409-33ac-4d8b-9a73-dc32e4256e10','b9ed7ad8-2358-4510-84e6-a774f71de4fa','45c51521-90ab-4ec0-ad78-915f204f9c49','be4fc744-5c4d-499f-abbd-06dbf9ac5ec7','d907410a-543b-48a5-85f0-a322e8859d39','b9c12169-2f8a-4492-93a2-6e60aa08e88e','6d478a75-48e4-4811-93ed-f8b52ea00ba3');
DELETE FROM payments      WHERE id IN ('4fa0faeb-b042-4804-b12b-79dc283d747b','388e6886-9e4a-484d-9676-1a164ce5dde3','5dd1deeb-9d23-472c-a156-0e52837857e3','c4af8d42-5801-4be6-a108-fb0d592ea865','0df84c1c-65c0-4e3b-908d-7bbb77c40cfa');
DELETE FROM customer_accounts WHERE id IN ('d55d2819-c4bc-4993-ae45-c65c2eae98a6','fdc3d312-51b5-4021-82ff-533f13a89846','72fb5450-dc81-44d2-b92e-34e80ca85366');
DELETE FROM staff         WHERE false; -- no test staff rows remain
DELETE FROM customers     WHERE id IN ('69023693-c8b7-4aa3-855d-fce71909e08b','ad2a1f28-5246-44f2-9db3-1087a8b50cf6','075a0993-7773-44d6-b358-6c082596e7e3');
DELETE FROM profiles      WHERE id IN ('e3c19752-6f8c-41bd-b3bc-f4b3e1f30e60','d3d3f421-5703-4ac3-90c0-b72bf95969c7','98a55dcd-1f24-4395-abf2-4478a9efa27f','291cce9f-767d-4939-a543-19b79fb02c1d');

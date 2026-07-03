import { verifyDriverLicense } from "./lib/driver-license-automation";

async function main(): Promise<void> {
  const result = await verifyDriverLicense(
    {
      name: "강희승",
      rrnFront: "760201",
      rrnBack: "1038038",
      licenseNumber: "11-05-06204941",
      serialNumber: "2GF988",
    },
    (step) => console.log("[step]", step),
    "diag-cancelfix-session",
  );
  console.log("RESULT:", JSON.stringify(result));
  process.exit(0);
}

main().catch((e) => {
  console.error("FATAL:", String(e).slice(0, 500));
  process.exit(1);
});

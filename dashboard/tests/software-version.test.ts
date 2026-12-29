import test from "node:test";
import assert from "node:assert/strict";
import { compareNumericVersions, isOutdatedVersion, softwareCatalogKey } from "../lib/software-version";

test("software versions compare numeric components rather than lexicographic strings",()=>{
  assert.equal(compareNumericVersions("1.2.9","1.2.10"),-1);
  assert.equal(compareNumericVersions("v10.0","9.9.9"),1);
  assert.equal(compareNumericVersions("2.4","2.4.0"),0);
  assert.equal(compareNumericVersions("2025.10.1","2025.9.9"),1);
});
test("unparseable versions are unknown, not falsely marked outdated",()=>{
  assert.equal(isOutdatedVersion("unknown","3.0"),null);
  assert.equal(isOutdatedVersion("3.0","3.1"),true);
  assert.equal(isOutdatedVersion("3.2","3.1"),false);
});
test("catalog keys normalize name and publisher case and whitespace",()=>{
  assert.equal(softwareCatalogKey("  Product X "," ACME "),softwareCatalogKey("product x","acme"));
});

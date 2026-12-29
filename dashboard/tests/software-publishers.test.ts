import test from "node:test";
import assert from "node:assert/strict";
import { classifyPublisher, normalizePublisherKey, normalizePublisherName, softwareSortSql } from "../lib/software-publishers";

test("publisher trust distinguishes missing, verified and unverified names",()=>{
 const keys=new Set([normalizePublisherKey("Contoso Corporation")]);
 assert.equal(classifyPublisher(null,keys),"unknown");
 assert.equal(classifyPublisher("   ",keys),"unknown");
 assert.equal(classifyPublisher(" contoso   corporation ",keys),"verified");
 assert.equal(classifyPublisher("Unknown Vendor",keys),"unverified");
 assert.equal(normalizePublisherName("  Contoso   Corporation  "),"Contoso Corporation");
 assert.equal(normalizePublisherName(""),null);
 assert.equal(normalizePublisherName("x".repeat(121)),null);
});

test("software sorting accepts only fixed SQL expressions and directions",()=>{
 assert.equal(softwareSortSql("publisher","desc").startsWith("lower(COALESCE(s.publisher,'')) DESC"),true);
 assert.equal(softwareSortSql("name; DROP TABLE software_inventory","desc").startsWith("lower(s.name) DESC"),true);
 assert.equal(softwareSortSql("collected_at","sideways").startsWith("s.collected_at ASC"),true);
});

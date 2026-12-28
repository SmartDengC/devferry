import { describe, expect, it } from "vitest";
import { makeReady, makePong } from "../src/index";
describe("P0 bridge contract", () => {
  it("correlates a v1 ping with pong", () => {
    expect(makePong({version:1,id:"req-1",type:"ping"})).toEqual({version:1,id:"req-1",type:"pong"});
  });
  it("correlates a v1 hello with ready", () => {
    expect(makeReady({version:1,id:"node-1",type:"hello"})).toEqual({version:1,id:"node-1",type:"ready"});
  });
  it("rejects wrong versions, missing IDs and unknown message types", () => {
    expect(makeReady({version:2,id:"x",type:"hello"})).toBeNull();
    expect(makePong({version:1,id:"",type:"ping"})).toBeNull();
    expect(makePong({version:1,id:"x",type:"start"})).toBeNull();
    expect(makeReady(null)).toBeNull();
  });
});

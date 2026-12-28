import { expect, it } from "vitest";
import { handleSmoke } from "../src/index";
it("routes a ping to the same protocol used by the IDE", () => {
  expect(handleSmoke({version:1,id:"p0",type:"ping"})).toEqual({version:1,id:"p0",type:"pong"});
});
it("rejects unsupported requests", () => {
  expect(handleSmoke({version:1,id:"p0",type:"chat.start"})).toBeNull();
});

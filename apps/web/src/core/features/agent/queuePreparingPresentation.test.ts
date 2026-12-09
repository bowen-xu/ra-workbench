import { describe, expect, it } from "vitest";
import { independentQueuePreparingPresentation } from "./queuePreparingPresentation";

describe("queue preparation presentation", () => {
  const request = {conversationId:"conversation",requestId:"request"};
  const receipt = {...request,turnId:"turn"};
  it("keeps independent recovered, unknown and unrelated claims available for recovery", () => {
    const owner = {phase:"sending",record:{intent:{queue:{inputId:"input"}},committed:null,start:null}};
    expect(independentQueuePreparingPresentation("input",owner,true)).toBe("sending");
    expect(independentQueuePreparingPresentation("input",owner,false)).toBe("recovery");
    expect(independentQueuePreparingPresentation("other",owner,true)).toBe("recovery");
    expect(independentQueuePreparingPresentation("input",{...owner,phase:"unknown"},true)).toBe("recovery");
    expect(independentQueuePreparingPresentation("input",{...owner,phase:"ready"},true,"input")).toBe("sending");
    expect(independentQueuePreparingPresentation("input",{...owner,phase:"ready"},false,"input")).toBe("recovery");
    expect(independentQueuePreparingPresentation("input",{...owner,phase:"ready"},true,"other")).toBe("recovery");
    expect(independentQueuePreparingPresentation("input",{...owner,phase:"ready"},true)).toBe("recovery");
    expect(independentQueuePreparingPresentation("other",{...owner,phase:"ready"},true,"other")).toBe("recovery");
    expect(independentQueuePreparingPresentation("input",{...owner,phase:"unknown"},true,"input")).toBe("recovery");
    expect(independentQueuePreparingPresentation("input",undefined,true,"input")).toBe("sending");
    expect(independentQueuePreparingPresentation("input",{phase:"idle",record:null},true,"input")).toBe("sending");
    expect(independentQueuePreparingPresentation("input",{phase:"unknown",record:null},true,"input")).toBe("recovery");
    expect(independentQueuePreparingPresentation("input",undefined,true,"other")).toBe("recovery");
    const independentRequest = {...request,queue:{inputId:"input"}};
    expect(independentQueuePreparingPresentation("input",{...owner,phase:"started",record:{...owner.record,committed:{result:{turnId:"turn"}},start:{request:independentRequest,result:receipt}}},false)).toBe("sent");
    expect(independentQueuePreparingPresentation("input",{...owner,phase:"started",record:{...owner.record,committed:{result:{turnId:"other"}},start:{request:independentRequest,result:receipt}}},false)).toBe("recovery");
    expect(independentQueuePreparingPresentation("input",undefined,false)).toBe("recovery");
  });
});

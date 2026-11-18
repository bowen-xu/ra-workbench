// Port of docling-pdf/src/textparse.rs affine/text state (MIT).
export class Mat {
  static readonly ID=new Mat(1,0,0,1,0,0);
  constructor(readonly a:number,readonly b:number,readonly c:number,readonly d:number,readonly e:number,readonly f:number){}
  then(m:Mat):Mat{return new Mat(this.a*m.a+this.b*m.c,this.a*m.b+this.b*m.d,this.c*m.a+this.d*m.c,this.c*m.b+this.d*m.d,this.e*m.a+this.f*m.c+m.e,this.e*m.b+this.f*m.d+m.f);}
  apply(x:number,y:number):[number,number]{return[this.a*x+this.c*y+this.e,this.b*x+this.d*y+this.f];}
}
export interface TextState { tc:number;tw:number;th:number;tl:number;trise:number;fsize:number }
export function defaultTextState():TextState{return{tc:0,tw:0,th:1,tl:0,trise:0,fsize:0};}

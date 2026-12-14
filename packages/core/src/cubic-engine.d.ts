export type Face='R'|'L'|'U'|'D'|'F'|'B';
export type Cubie={id:string;p:number[];stickers:{n:number[];color:Face}[]};
export class Cube {cubies:Cubie[];reset():void;apply(move:string):void;solved():boolean;progress():number;snapshot():string;net():Record<Face,Face[]>}
export class Renderer {constructor(canvas:HTMLCanvasElement,cube:Cube);cube:Cube;resize():void;setQuality(q:string):void;setView(y?:number,p?:number,d?:number):void;orbit(dx:number,dy:number):void;zoom(delta:number):void;update(dt:number,reduced?:boolean):boolean;render(active?:{axis:number;layer:number;angle:number}|null):void;dirty:boolean}
export const FACE_IDS:Face[];
export const PALETTES:Record<string,Record<Face,string>>;
export const FACES:Record<string,number[]>;
export function scramble(n?:number,rng?:()=>number):string[];
export function inverse(m:string):string;
export function parse(m:string):{axis:number;layer:number;sign:number;count:number};
export function simplify(m:string[]):string[];

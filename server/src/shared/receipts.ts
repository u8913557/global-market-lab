export type Receipt = {payDate:string; confirmed?:boolean|null};
export function paidBy(r:Receipt,day:string) {
  return r.payDate<=day && r.confirmed!==false;
}

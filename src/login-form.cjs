// Use normal keyboard events and blur so controlled forms can finish validation.
async function enter(field,value){
 await field.click();
 if(await field.inputValue()!==value){
  await field.press('ControlOrMeta+A');await field.press('Backspace');
  await field.pressSequentially(value,{delay:80});
 }
 await field.press('Tab');
 if(await field.inputValue()!==value)throw Error('LOGIN_FIELD_VALUE_NOT_CONFIRMED');
}
async function preparePhone(page,frame,phone){
 await page.bringToFront();
 // The SMS form is already visible; clicking its selected tab can reset form state.
 const field=frame.getByPlaceholder('手机号',{exact:true});
 await field.waitFor({state:'visible'});await enter(field,phone);
 const checkbox=frame.locator('input[type="checkbox"]');
 if(!await checkbox.isChecked())await frame.locator('label.el-checkbox').click();
 if(!await checkbox.isChecked())throw Error('LOGIN_AGREEMENT_NOT_CONFIRMED');
 await page.waitForTimeout(300);
}
module.exports={enter,preparePhone};

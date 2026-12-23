import { byId as $, message, element } from './view.js'

export function setupOnboarding({save,go}){
  const dialog=$('onboardingDialog'),content=$('guideContent')
  const welcome=$('welcomeGuide')
  const controls=['guideNext','guideBack','guideFinish','guideSkip','guideClose','beginGuide','skipWelcomeGuide','reopenGuide'].map($)
  let profile={},completed=null,saving=false,opener,step=0,goal=null,knows=null
  function renderWelcome(){
    welcome.hidden=completed!==false || profile.serviceCount>0
    const car=profile.hasVehicle
    $('welcomeTitle').textContent=car?'ماشین من چطور به شما کمک کند؟':'اولین خودروی خود را اضافه کنید'
    $('welcomeDescription').textContent=car?'با انتخاب یک هدف، مستقیماً به بخش مناسب خودروی فعلی می‌روید.':'برای ثبت سرویس یا مشاهدهٔ موعد و هزینه‌ها یک خودرو اضافه کنید. هر زمان خواستید می‌توانید شروع کنید.'
    $('beginGuide').textContent=car?'انتخاب مسیر شروع':'افزودن اولین خودرو'
  }
  function option(value,title,detail,chosen,onChoose){
    const el=element('button')
    el.type='button';el.className='guide-option button button--secondary'
    el.dataset.guideChoice=value
    el.setAttribute('aria-pressed',String(chosen===value))
    el.append(element('strong',title),element('span',detail))
    el.onclick=()=>{onChoose(value);renderStep(false);content.querySelector('[data-guide-choice="'+value+'"]')?.focus()}
    return el
  }
  function recommendation(){
    if(!profile.hasVehicle)return {target:'garage',title:'افزودن خودرو',hint:'مدل خودرو را وارد کنید. سال ساخت و کارکرد فعلی اختیاری‌اند.'}
    if(goal==='reminders'){
      if(profile.currentKm==null){
        if(step===0||knows===null)return null
        if(knows==='known')return {target:'mileage',title:'وارد کردن کارکرد',hint:'عدد کیلومترشمار فعلی را وارد کنید تا فاصله تا موعدهای ثبت‌شده محاسبه شود.'}
        return {target:'service-reminders',title:'ثبت سرویس',hint:'بدون کارکرد فعلی هم می‌توانید سابقهٔ سرویس و بازهٔ تعویض قطعات را ثبت کنید.'}
      }
      if(profile.hasPartStatus)return {target:'parts',title:profile.hasConfiguredDue?'مشاهدهٔ موعد قطعات':'مشاهدهٔ قطعات و تعیین موعد',hint:'قطعات ثبت‌شده و وضعیت موعد آن‌ها را بررسی کنید. برای قطعات بدون موعد می‌توانید بازهٔ تعویض مشخص کنید.'}
      return {target:'service-reminders',title:'ثبت سرویس',hint:'تاریخ، کارکرد زمان سرویس و قطعات را ثبت کنید. اگر بازهٔ تعویض را می‌دانید، موعد بعدی محاسبه می‌شود.'}
    }
    if(goal==='cost'){
      return profile.monthServiceCount>0
        ? {target:'report',title:'مشاهدهٔ گزارش ماهانه',hint:'گزارش این ماه فقط هزینه‌هایی را جمع می‌کند که در سوابق وارد کرده‌اید.'}
        : {target:'service-cost',title:'ثبت سرویس و هزینه‌ها',hint:'هنوز برای این ماه سرویسی ثبت نشده است. هنگام ثبت سرویس، قیمت قطعه و عکس رسید اختیاری‌اند.'}
    }
    if(goal==='history'){
      return profile.serviceCount>0
        ? {target:'history',title:'مشاهدهٔ سوابق',hint:'تاریخ، کیلومتر، قطعات و جزئیات سوابق ثبت‌شدهٔ خودروی فعلی را ببینید.'}
        : {target:'service-history',title:'ثبت اولین سابقه',hint:'اولین سابقه را با تاریخ، کیلومتر زمان سرویس و قطعات ثبت کنید؛ سرویس‌های گذشته را هم می‌توانید وارد کنید.'}
    }
    return null
  }
  function renderStep(focus=true){
    const car=profile.hasVehicle
    const question=car&&goal==='reminders'&&profile.currentKm==null&&step===1
    const advice=recommendation()
    $('guideProgress').textContent=!car?'شروع با خودرو':question?'کارکرد خودرو':'انتخاب مسیر'
    $('guideProgressBar').style.inlineSize=(advice?'100%':question?'75%':'50%')
    $('guideTitle').textContent=!car?'برای شروع یک خودرو اضافه کنید':question?'کارکرد فعلی خودرو را می‌دانید؟':'دوست دارید ماشین من چه کمکی به شما کند؟'
    content.replaceChildren()
    if(car&&!question){
      content.append(element('p','برای خودروی '+profile.model+' یکی را انتخاب کنید. هر سه امکان همیشه در دسترس هستند.'))
      content.append(option('reminders','موعد تعویض‌ها','بدانم چه زمانی قطعه‌ای نیاز به تعویض دارد.',goal,v=>{goal=v;knows=null}),
        option('cost','هزینه‌ها و رسیدها','هزینه‌های سرویس و رسیدها را یکجا ببینم.',goal,v=>{goal=v;knows=null}),
        option('history','سابقهٔ خودرو','تاریخ و کارکرد سرویس‌های قبلی را پیدا کنم.',goal,v=>{goal=v;knows=null}))
    }else if(question){
      content.append(element('p','کارکرد فعلی همان عدد کیلومترشمار خودروست؛ با کارکرد زمان سرویس فرق دارد.'))
      content.append(option('known','بله، می‌دانم','می‌توانم عدد فعلی را وارد کنم.',knows,v=>knows=v),
        option('unknown','فعلاً مطمئن نیستم','فعلاً بدون آن سابقه ثبت می‌کنم.',knows,v=>knows=v))
    }
    if(advice){
      const hint=element('p',advice.hint);hint.className='notice';hint.setAttribute('role','status');content.append(hint)
      $('guideFinish').textContent=advice.title
    }
    $('guideBack').hidden=!question
    $('guideNext').hidden=!(car&&goal==='reminders'&&profile.currentKm==null&&!question)
    $('guideFinish').hidden=!advice
    if(focus)$('guideTitle').focus()
  }
  function open(){
    opener=document.activeElement
    step=0;goal=null;knows=null
    message($('guideError'),'')
    dialog.showModal();renderStep()
  }
  function addFirst(){
    if(dialog.open){opener=null;dialog.close()}
    // Adding a vehicle is optional and is not itself completion of the guide.
    go('garage')
  }
  async function finish(target,control){
    if(saving)return
    if(target==='garage'){addFirst();return}
    let replayFocus=false
    saving=true;controls.forEach(n=>n.disabled=true);content.inert=true
    message($('guideError'),'')
    try{
      if(completed!==true){
        const ok=await save(control)
        if(!ok){if(dialog.open)message($('guideError'),'ذخیرهٔ وضعیت راهنما انجام نشد. دوباره تلاش کنید یا راهنما را ببندید.');return}
      }
      completed=true;renderWelcome()
      if(target)opener=null
      if(dialog.open)dialog.close()
      if(target)go(target)
      else replayFocus=true
    }finally{
      saving=false;controls.forEach(n=>n.disabled=false);content.inert=false
      if(replayFocus)$('reopenGuide').focus({preventScroll:true})
    }
  }
  $('beginGuide').onclick=()=>profile.hasVehicle?open():addFirst()
  $('reopenGuide').onclick=open
  $('skipWelcomeGuide').onclick=e=>finish(undefined,e.currentTarget)
  $('guideSkip').onclick=e=>finish(undefined,e.currentTarget)
  $('guideClose').onclick=()=>dialog.close()
  $('guideNext').onclick=()=>{if(goal==='reminders'&&profile.currentKm==null&&step===0){step=1;knows=null;renderStep()}}
  $('guideBack').onclick=()=>{step=0;knows=null;renderStep()}
  $('guideFinish').onclick=e=>{const advice=recommendation();if(advice)finish(advice.target,e.currentTarget)}
  dialog.addEventListener('cancel',event=>{if(saving)event.preventDefault()})
  dialog.addEventListener('close',()=>{if(opener?.isConnected&&!opener.closest('[hidden]'))opener.focus({preventScroll:true})})
  document.querySelectorAll('[data-guide-go]').forEach(node=>node.onclick=()=>go(node.dataset.guideGo))
  return {update(info){profile=info;renderWelcome()},status(value){if(completed!==true){completed=value;renderWelcome()}}}
}

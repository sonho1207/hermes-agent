// Public enrolment key for this Dashboard. Private key stays protected by DPAPI.
const key='MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAntxxgpLdDgz22n5Rb4emFZFV12GeqmWuff6koeirzHFE2rQNMI3xO95q/ZW3z7MTpzOPsZqqCjwy89qUm9WOVooy4YgPPSnZEkDshACHlh3QOqlQzxG+7bYqEy4oZDvhKCDzUu2yFZuZZOCO6pgG242EMrBA2tXGkCYDY6mXO3ByyCBzlTVeNtpQKnHPHP9/MypU/RJXQD8qccftzn8WbvAW2Jprsu02S+Hiv2nxz10398Zdwk/aw5tLxWyj3fMG6ifMe1w2KiUtv2bFJ+3ikLKpVrn0c1UHfC7P5ZHIop6WkFosGI0xjRktGrWjwT7EabuOdDKbX15jBapo2Q/z0oT+CUrfh9sGrWqliV2E8Je3mTEzB+1EDtNZzuHKMJMZePw/tz2cT9+ngELqQReeRVLmnci2fG3qf9ueJtyevDqbK2KwawP2yzpfo+NWLqeHMXMaBoAlPJrKItpuYBRAZMbUBVl4D0VO14XsotBMp1MDg0CldS1R2M/ZYYD3LndfAgMBAAE=';
let loaded:Promise<void>|undefined;
export function load(){
 if(!loaded)loaded=new Promise<void>((resolve,reject)=>{
 const s=document.createElement('script');s.src='/ama-lib/forge-1.4.5.min.js';s.integrity='sha384-j3T6ViyQgBKi+6ulkItuaAgibuUn49K8np6fG2FYut60bl6mkwvnUd5fi5+ra3FQ';
 s.onload=()=>resolve();s.onerror=()=>{loaded=undefined;reject(Error('Không tải được bộ mã hóa.'))};document.head.appendChild(s)
 });return loaded;
}
export async function sealPage(data:{app:string,page:string,secret:string,token:string}){
 try{
 await load();
 const f=(window as unknown as {forge:any}).forge;
 const rand=(n:number)=>String.fromCharCode(...crypto.getRandomValues(new Uint8Array(n)));
 const aes=rand(32),iv=rand(12),cipher=f.cipher.createCipher('AES-GCM',aes);
 cipher.start({iv,additionalData:'AMA1',tagLength:128});
 cipher.update(f.util.createBuffer(JSON.stringify({...data,time:Math.floor(Date.now()/1000)}),'utf8'));
 if(!cipher.finish())throw Error();
 const rsa=f.pki.publicKeyFromAsn1(f.asn1.fromDer(atob(key)));
 const wrapped=rsa.encrypt(aes,'RSA-OAEP',{md:f.md.sha256.create(),mgf1:{md:f.md.sha256.create()},seed:rand(32)});
 return ['AMA1',btoa(wrapped),btoa(iv),btoa(cipher.output.getBytes()+cipher.mode.tag.getBytes())].join('.');
 }catch{throw Error('Không thể mã hóa. Chưa gửi thông tin. Hãy tải lại trang.')}
}

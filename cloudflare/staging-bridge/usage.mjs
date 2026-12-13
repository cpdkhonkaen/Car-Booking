// D1 includes index operations in rows_written. Track only this Worker's own activity.
export function meter(db,ctx){
  const day=Math.floor(Date.now()/86400000);
  let reads=0,writes=0;
  const record=result=>{
    reads+=result.meta?.rows_read||0;
    writes+=result.meta?.rows_written||0;
    return result;
  };
  const wrap=stmt=>({
    stmt,bind:(...values)=>wrap(stmt.bind(...values)),
    async first(){return record(await stmt.all()).results[0]??null},
    async all(){return record(await stmt.all())},
    async run(){return record(await stmt.run())}
  });
  return {
    DB:{prepare:sql=>wrap(db.prepare(sql)),async batch(xs){return (await db.batch(xs.map(x=>x.stmt))).map(record)}},
    flush(){
      if(!reads&&!writes)return;
      ctx.waitUntil(db.prepare(`INSERT INTO app_usage VALUES(?,?,1,?,?) ON CONFLICT(day) DO UPDATE SET
        requests=requests+1,reads=reads+excluded.reads,writes=writes+excluded.writes`)
        .bind(day,Date.now(),reads+1,writes+1).run());
    }
  };
}
export async function usage(db){
  const now=Date.now();
  const r=await db.prepare('SELECT * FROM app_usage WHERE day=?').bind(Math.floor(now/86400000)).all();
  return {...r.results[0],bytes:r.meta?.size_after??null,now};
}

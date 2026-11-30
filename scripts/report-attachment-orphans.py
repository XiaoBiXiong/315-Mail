"""Read-only attachment reconciliation. Never deletes or modifies any files."""
import argparse,json,pathlib,sqlite3,time

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--database',required=True)
parser.add_argument('--attachments',required=True)
parser.add_argument('--minimum-age-hours',type=float,default=24)
parser.add_argument('--details',action='store_true')
args=parser.parse_args()
if args.minimum_age_hours<0:parser.error('minimum age must be nonnegative')
root=pathlib.Path(args.attachments).resolve(strict=True)
db=pathlib.Path(args.database).resolve(strict=True)
connection=sqlite3.connect(db.as_uri()+'?mode=ro',uri=True)
connection.execute('PRAGMA query_only=ON')
referenced={str(pathlib.Path(row[0]).absolute()) for row in connection.execute('SELECT storage_path FROM attachments')}
connection.close()
now=time.time();unreferenced=[];recent=0;missing=0;total=0
for path in root.rglob('*'):
 if not path.is_file() or path.is_symlink():continue
 total+=1
 if str(path.absolute()) in referenced:continue
 info=path.stat()
 if now-info.st_mtime<args.minimum_age_hours*3600:recent+=1;continue
 unreferenced.append({'path':str(path.relative_to(root)),'bytes':info.st_size})
for path in referenced:
 if not pathlib.Path(path).is_file():missing+=1
result={'readOnly':True,'scannedFiles':total,'unreferencedOlderFiles':len(unreferenced),'unreferencedBytes':sum(x['bytes'] for x in unreferenced),'recentUnreferencedFiles':recent,'missingReferencedFiles':missing,'note':'A concurrent transaction may change these results. No files were removed.'}
if args.details:result['files']=unreferenced
print(json.dumps(result,ensure_ascii=False,indent=2))

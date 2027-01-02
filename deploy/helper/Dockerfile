# The helper PC container (TASK-4948), built on that PC by the installer.
FROM python:3.13-alpine
RUN pip install --no-cache-dir --root-user-action=ignore websockets==15.0.1
COPY helper.py /helper.py
ENTRYPOINT ["python", "-I", "/helper.py"]
CMD ["run"]
